import Anthropic from "@anthropic-ai/sdk";
import {jsonSchemaOutputFormat} from "@anthropic-ai/sdk/helpers/json-schema";

// The language model that reads notes on payments with people, from one of two places:
// - any service with an OpenAI-compatible chat completions API (LLM_BASE_URL, LLM_MODEL and,
//   if it needs one, LLM_API_KEY): OpenRouter, Groq, Together, Gemini, or a model you run
//   yourself with Ollama, LM Studio or vLLM
// - Claude Haiku from Anthropic (ANTHROPIC_API_KEY)
// LLM_BASE_URL wins when both are set. With neither, nothing is sent anywhere.

const CLAUDE_MODEL = "claude-haiku-5-5";
// A model on your own computer can take minutes, more so the first time it loads
const timeoutMs = () => (Number(process.env.LLM_TIMEOUT_SECONDS) || 180) * 1000;

export type Provider =
    | {
    kind: "openai", baseUrl: string, apiKey: string | null, model: string, visionModel: string,
    // Sent as reasoning_effort only when set: "none" makes a thinking model like gemma4 or
    // qwen3 answer in seconds instead of minutes; servers that don't know it may refuse it
    reasoningEffort: string | null,
}
    | { kind: "anthropic" };

export function llmProvider(): Provider | null {
    const baseUrl = process.env.LLM_BASE_URL?.trim();
    const model = process.env.LLM_MODEL?.trim();
    if (baseUrl && model) {
        return {
            kind: "openai", baseUrl: baseUrl.replace(/\/+$/, ""), apiKey: process.env.LLM_API_KEY?.trim() || null,
            model, visionModel: process.env.LLM_VISION_MODEL?.trim() || model,
            reasoningEffort: process.env.LLM_REASONING_EFFORT?.trim() || null,
        };
    }
    if (process.env.ANTHROPIC_API_KEY?.trim()) return {kind: "anthropic"};
    return null;
}

export function llmEnabled() {
    return llmProvider() !== null;
}

// A failure with a message to show
export class LlmError extends Error {
    // True when every later request would fail the same way (a wrong key or model)
    constructor(message: string, readonly fatal = false) {
        super(message);
    }
}

export type Part = { type: "text", text: string } | { type: "image", mediaType: string, data: string };

export type JsonRequest = {
    system?: string;
    parts: Part[];
    // A JSON schema for an object; the answer is checked by the caller too, since not every
    // OpenAI-compatible server enforces it
    schema: Record<string, unknown>;
    // Little thinking for simple readings
    effort: "low" | "medium";
};

// Asks the model and returns its answer parsed as JSON. Throws LlmError.
export async function askForJson(request: JsonRequest): Promise<unknown> {
    const provider = llmProvider();
    if (!provider) throw new LlmError("No AI model is set up. See the README to add one.", true);
    return provider.kind === "anthropic" ? askClaude(request) : askCompatible(provider, request);
}

async function askClaude(request: JsonRequest): Promise<unknown> {
    const client = new Anthropic({timeout: timeoutMs(), maxRetries: 1});
    let response;
    try {
        response = await client.messages.parse({
            model: CLAUDE_MODEL,
            max_tokens: 16000,
            ...(request.system ? {system: request.system} : {}),
            output_config: {
                effort: request.effort,
                format: jsonSchemaOutputFormat(request.schema as { type: "object" }),
            },
            messages: [{
                role: "user",
                content: request.parts.map((p) => p.type === "text"
                    ? {type: "text" as const, text: p.text}
                    : {type: "image" as const, source: {type: "base64" as const, media_type: p.mediaType as "image/jpeg", data: p.data}}),
            }],
        });
    } catch (error) {
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
            throw new LlmError("Claude rejected ANTHROPIC_API_KEY. Check the key in the server's .env.", true);
        }
        if (error instanceof Anthropic.RateLimitError) throw new LlmError("Claude is busy right now. Try again in a minute.");
        if (error instanceof Anthropic.APIConnectionError) throw new LlmError("Couldn't reach Claude. Try again.");
        if (error instanceof Anthropic.APIError) throw new LlmError(`Claude couldn't do that (${error.status ?? "error"}).`);
        throw error;
    }
    if (response.stop_reason !== "end_turn" || response.parsed_output == null) {
        throw new LlmError(response.stop_reason === "refusal" ? "Claude declined to read that." : "Claude's answer was cut short.");
    }
    return response.parsed_output;
}

type ChatResponse = {
    choices?: { message?: { content?: string | { type: string, text?: string }[] | null, refusal?: string | null }, finish_reason?: string }[],
    error?: { message?: string } | string,
};

// How the server describes a failure, for the message
function serverMessage(body: string) {
    try {
        const parsed = JSON.parse(body) as ChatResponse;
        const message = typeof parsed.error === "string" ? parsed.error : parsed.error?.message;
        if (message) return message.slice(0, 200);
    } catch {
        // Not JSON
    }
    return body.slice(0, 200);
}

async function askCompatible(provider: Extract<Provider, { kind: "openai" }>, request: JsonRequest): Promise<unknown> {
    const hasImage = request.parts.some((p) => p.type === "image");
    const model = hasImage ? provider.visionModel : provider.model;
    // Plain text where there's no image, since some servers only take a string
    const content = hasImage
        ? request.parts.map((p) => p.type === "text"
            ? {type: "text", text: p.text}
            : {type: "image_url", image_url: {url: `data:${p.mediaType};base64,${p.data}`}})
        : request.parts.map((p) => p.type === "text" ? p.text : "").join("\n\n");
    const schemaText = `Answer with only a JSON object that matches this JSON schema:\n${JSON.stringify(request.schema)}`;

    // A schema the server enforces first; servers that don't support that get the schema in
    // the prompt and JSON mode instead
    const attempts = [
        {response_format: {type: "json_schema", json_schema: {name: "answer", strict: true, schema: request.schema}}, inPrompt: false},
        {response_format: {type: "json_object"}, inPrompt: true},
    ];
    let lastError = "";
    for (const attempt of attempts) {
        const system = [request.system, attempt.inPrompt ? schemaText : null].filter(Boolean).join("\n\n");
        const body = {
            model,
            messages: [...(system ? [{role: "system", content: system}] : []), {role: "user", content}],
            response_format: attempt.response_format,
            ...(provider.reasoningEffort ? {reasoning_effort: provider.reasoningEffort} : {}),
        };
        let response: Response;
        try {
            response = await fetchWithRetry(`${provider.baseUrl}/chat/completions`, {
                method: "POST",
                headers: {"content-type": "application/json", ...(provider.apiKey ? {authorization: `Bearer ${provider.apiKey}`} : {})},
                body: JSON.stringify(body),
            });
        } catch (error) {
            if (error instanceof DOMException && error.name === "TimeoutError") {
                throw new LlmError(`The AI model took longer than ${timeoutMs() / 1000} seconds. Try again, or raise LLM_TIMEOUT_SECONDS.`);
            }
            throw new LlmError(`Couldn't reach the AI model at ${new URL(provider.baseUrl).host}. Check LLM_BASE_URL.`);
        }
        const text = await response.text();
        if (response.status === 401 || response.status === 403) {
            throw new LlmError("The AI service rejected LLM_API_KEY. Check the key in the server's .env.", true);
        }
        if (response.status === 404) throw new LlmError(`The AI service doesn't know the model “${model}”. Check LLM_MODEL.`, true);
        if (response.status === 429) throw new LlmError("The AI service is busy right now. Try again in a minute.");
        if (response.status === 400 || response.status === 422) {
            lastError = serverMessage(text);
            // An image the model can't take won't work in JSON mode either
            if (hasImage && /image|vision|multimodal|modalit/i.test(lastError)) {
                throw new LlmError(`“${model}” can't read images. Set LLM_VISION_MODEL to a model that can.`, true);
            }
            continue;
        }
        if (!response.ok) throw new LlmError(`The AI service couldn't do that (${response.status}): ${serverMessage(text)}`);

        let parsed: ChatResponse;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new LlmError("The AI service sent something that isn't JSON. Check LLM_BASE_URL (it usually ends in /v1).");
        }
        const choice = parsed.choices?.[0];
        if (choice?.message?.refusal) throw new LlmError("The AI model declined to read that.");
        if (choice?.finish_reason === "length") throw new LlmError("The AI model's answer was cut short.");
        const raw = choice?.message?.content;
        const answer = typeof raw === "string" ? raw : raw?.map((p) => p.text ?? "").join("") ?? "";
        const json = extractJson(answer);
        if (json === undefined) throw new LlmError("The AI model didn't answer in JSON. Try another model.");
        return json;
    }
    throw new LlmError(`The AI service didn't take the request: ${lastError}`);
}

// Once more after a moment when the service is overloaded
async function fetchWithRetry(url: string, init: RequestInit) {
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(url, {...init, signal: AbortSignal.timeout(timeoutMs())});
        if (attempt > 0 || (response.status < 500 && response.status !== 429)) return response;
        await new Promise((resolve) => setTimeout(resolve, 1500));
    }
}

// The JSON object in a model's answer: some wrap it in ``` fences or think out loud first
export function extractJson(answer: string): unknown {
    const text = answer.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
    for (const candidate of [text, fenced, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
        if (!candidate) continue;
        try {
            return JSON.parse(candidate);
        } catch {
            // Try the next way
        }
    }
    return undefined;
}
