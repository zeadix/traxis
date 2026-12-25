/**
 * 全局变量（与 Foxglove 的 Variables 对应）：值可以注入 xv-query 的过滤表达式。
 * 变量以 $name 形式在过滤表达式中引用，如 `speed > $阈值`。
 * 存储：内存 + localStorage（按包 URL）。
 */
import { useCallback, useEffect, useState } from "react";

export interface Variable {
  name: string;
  value: string;
  /** number：表达式里作为数字替换；string：加引号 */
  kind: "number" | "string";
  range?: [number,number,number];
}

const key = (pkgUrl: string) => `xv-vars:${pkgUrl}`;

export function loadVariables(pkgUrl: string): Variable[] {
  try {
    const raw = localStorage.getItem(key(pkgUrl));
    return raw ? (JSON.parse(raw) as Variable[]) : [];
  } catch {
    return [];
  }
}

export function saveVariables(pkgUrl: string, vars: Variable[]) {
  try {
    localStorage.setItem(key(pkgUrl), JSON.stringify(vars));
  } catch {
    /* 忽略 */
  }
}

/** 把 $name 替换为字面量；未定义变量保持原样（表达式引擎会报未知标识符）。 */
export function substituteVariables(expr: string, vars: Variable[]): string {
  if (!expr.includes("$")) return expr;
  let out = expr;
  for (const v of vars) {
    const token = `$${v.name}`;
    const literal = v.kind === "number" ? (Number.isFinite(Number(v.value)) ? v.value : "0") : `"${v.value.replace(/"/g, '\\"')}"`;
    out = out.split(token).join(literal);
  }
  return out;
}

export function useVariables(pkgUrl: string) {
  const [vars, setVars] = useState<Variable[]>(() => loadVariables(pkgUrl));
  useEffect(() => {
    setVars(loadVariables(pkgUrl));
  }, [pkgUrl]);
  const update = useCallback(
    (next: Variable[]) => {
      setVars(next);
      saveVariables(pkgUrl, next);
    },
    [pkgUrl],
  );
  return { vars, update };
}
