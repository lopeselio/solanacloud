import { chat } from "@/lib/enclave";

const MAX_PROMPT = 500;

export async function POST(request: Request) {
  let prompt: unknown;
  try {
    ({ prompt } = await request.json());
  } catch {
    return Response.json({ error: "Send JSON: { prompt }" }, { status: 400 });
  }
  if (typeof prompt !== "string" || !prompt.trim()) {
    return Response.json({ error: "Write a prompt first." }, { status: 400 });
  }
  if (prompt.length > MAX_PROMPT) {
    return Response.json({ error: `Keep prompts under ${MAX_PROMPT} characters.` }, { status: 400 });
  }
  const result = await chat(prompt.trim());
  return Response.json(result, { status: result.error ? 502 : 200 });
}
