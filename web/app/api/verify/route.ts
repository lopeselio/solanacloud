import { attest } from "@/lib/enclave";

export async function POST() {
  const result = await attest();
  return Response.json(result, { status: result.ok ? 200 : 502 });
}
