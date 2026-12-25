import { localWords, getLang } from "../i18n.ts";
import words from "./words.json" with { type: "json" };

type Labels = Record<keyof typeof words, string>;
function dictionary(column: number) {
  return Object.fromEntries(Object.entries(words).map(([key, pair]) => [key, pair[column]])) as Labels;
}
const zh = dictionary(0),
  en = dictionary(1);
export const labels = () => (getLang() === "zh" ? zh : localWords(en));
