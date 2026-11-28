import {createServer, IncomingMessage, Server} from "node:http";
import {AddressInfo} from "node:net";

// A stand-in for an OpenAI-compatible chat completions server (OpenRouter, Groq, Ollama...),
// set up through LLM_BASE_URL. Like real ones it can refuse JSON-schema mode, think out loud
// before the JSON, or not take images.

export type CompatibleRequest = { body: any, text: string, hasImage: boolean, authorization: string | undefined };

type Options = {
    // Answers 400 to response_format json_schema, as servers without structured outputs do
    noJsonSchema?: boolean,
    // Wraps the answer the way some reasoning models do
    wrap?: (json: string) => string,
    // Answers 400 to images, like a text-only model
    noImages?: boolean,
    status?: number,
};

export async function startFakeOpenAI(answer: (request: CompatibleRequest) => unknown, options: Options = {}) {
    const requests: CompatibleRequest[] = [];
    const server: Server = createServer(async (req: IncomingMessage, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const user = body.messages.find((m: any) => m.role === "user").content;
        const parts = typeof user === "string" ? [{type: "text", text: user}] : user;
        const request = {
            body,
            text: parts.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n"),
            hasImage: parts.some((p: any) => p.type === "image_url"),
            authorization: req.headers.authorization,
        };
        requests.push(request);
        const fail = (status: number, message: string) => {
            res.writeHead(status, {"content-type": "application/json"});
            res.end(JSON.stringify({error: {message}}));
        };
        if (req.url !== "/v1/chat/completions") return fail(404, "not found");
        if (options.status) return fail(options.status, "nope");
        if (options.noJsonSchema && body.response_format?.type === "json_schema") return fail(400, "response_format json_schema is not supported");
        if (options.noImages && request.hasImage) return fail(400, "This model does not support image input");
        const json = JSON.stringify(answer(request));
        res.writeHead(200, {"content-type": "application/json"});
        res.end(JSON.stringify({
            id: "chatcmpl-1", object: "chat.completion", model: body.model,
            choices: [{index: 0, finish_reason: "stop", message: {role: "assistant", content: options.wrap ? options.wrap(json) : json}}],
        }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const {port} = server.address() as AddressInfo;

    const names = ["LLM_BASE_URL", "LLM_MODEL", "LLM_VISION_MODEL", "LLM_API_KEY"] as const;
    const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1/`;
    process.env.LLM_MODEL = "small-text-model";
    process.env.LLM_VISION_MODEL = "vision-model";
    process.env.LLM_API_KEY = "compatible-key";

    return {
        requests,
        async stop() {
            for (const n of names) {
                if (previous[n] === undefined) delete process.env[n];
                else process.env[n] = previous[n];
            }
            await new Promise((resolve) => server.close(resolve));
        },
    };
}
