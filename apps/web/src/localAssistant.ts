import { parseCondition } from "./analysis";
type Model = {
  availability(): Promise<string>;
  create(): Promise<{ prompt(input: string): Promise<string>; destroy(): void }>;
};
// Never send recordings, topics or samples to a remote endpoint. The model
// proposes a predicate only. Numbers and time intervals are evaluated locally.
export async function suggest(request: string, model = (globalThis as { LanguageModel?: Model }).LanguageModel) {
  if (!model || (await model.availability()) !== "available") return;
  const session = await model.create();
  try {
    const answer = await session.prompt(
      "Convert the user's condition on one scalar to exactly this grammar: <op> <number> for <milliseconds> ms. op is > >= < <= =. Output no other text. Use 0 ms if there is no duration. If not a numeric comparison, return INVALID. User request: " +
        JSON.stringify(request.slice(0, 500)),
    );
    if (answer.length > 96) return;
    const rule = parseCondition(answer);
    if (!rule || rule.name || !Number.isFinite(rule.ms) || !Number.isFinite(rule.value)) return;
    return rule.op + " " + rule.value + " for " + rule.ms + " ms";
  } finally {
    session.destroy();
  }
}
