import {createServer, IncomingMessage, Server} from "node:http";
import {AddressInfo} from "node:net";

// A stand-in for api.anthropic.com so tests exercise the real SDK over HTTP. `answer` returns
// the structured output for each request; it's sent back as the message's text, as the API does.

export type ClaudeRequest = { body: any, text: string, hasImage: boolean };

export async function startFakeClaude(answer: (request: ClaudeRequest) => unknown | { status: number }) {
    const requests: ClaudeRequest[] = [];
    const server: Server = createServer(async (req: IncomingMessage, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const content = body.messages[0].content;
        const blocks = typeof content === "string" ? [{type: "text", text: content}] : content;
        const request = {
            body,
            text: blocks.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n"),
            hasImage: blocks.some((b: any) => b.type === "image"),
        };
        requests.push(request);
        const output = answer(request);
        if (output && typeof output === "object" && "status" in output) {
            res.writeHead((output as { status: number }).status, {"content-type": "application/json"});
            res.end(JSON.stringify({type: "error", error: {type: "authentication_error", message: "rejected"}}));
            return;
        }
        res.writeHead(200, {"content-type": "application/json"});
        res.end(JSON.stringify({
            id: `msg_${requests.length}`, type: "message", role: "assistant", model: body.model,
            content: [{type: "text", text: JSON.stringify(output)}],
            stop_reason: "end_turn", stop_sequence: null,
            usage: {input_tokens: 100, output_tokens: 20},
        }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const {port} = server.address() as AddressInfo;

    const previous = {key: process.env.ANTHROPIC_API_KEY, url: process.env.ANTHROPIC_BASE_URL};
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;

    return {
        requests,
        async stop() {
            process.env.ANTHROPIC_API_KEY = previous.key;
            process.env.ANTHROPIC_BASE_URL = previous.url;
            if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY;
            if (previous.url === undefined) delete process.env.ANTHROPIC_BASE_URL;
            await new Promise((resolve) => server.close(resolve));
        },
    };
}

// Reads the payments list out of the prompt and answers by words in each note
export function byNote(words: Record<string, string>) {
    return (request: { text: string }) => {
        const list = JSON.parse(request.text.slice(request.text.indexOf("[", request.text.indexOf("Payments ("))));
        return {
            payments: list.map((p: { id: number, note: string | null }) => {
                const match = Object.entries(words).find(([word]) => p.note?.toLowerCase().includes(word));
                return {id: p.id, category: match ? match[1] : "unknown", sure: Boolean(match)};
            }),
        };
    };
}
