import {t} from "./i18n";

function byteLabel(n: number) {
  const rank = n < 1000 ? 0 : Math.min(4, Math.floor(Math.log10(n) / 3));
  return (n / (1000 ** rank)).toFixed(rank === 0 ? 0 : 2) + " " + ["B","kB","MB","GB","TB"][rank];
}

export function mcapReadLabel(bytes: number, fileSize: number) {
  return t("mcap.network", {read:byteLabel(bytes),size:byteLabel(fileSize)});
}
