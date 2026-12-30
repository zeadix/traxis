import { satisfiesRange, type ExtManifest, type PackageDependency } from "./manifest.ts";

export interface PackageState {
  manifest: ExtManifest;
  disabled: boolean;
  dev?: boolean;
}

export function dependencyProblem(
  owner: PackageState,
  lookup: (name: string) => PackageState | undefined,
): PackageDependency | undefined {
  return owner.manifest.dependencies?.find(({ name, version }) => {
    const provider = lookup(name);
    return !provider || provider.disabled || (!owner.dev && provider.dev) ||
      !satisfiesRange(provider.manifest.version, version);
  });
}

/** Publish providers before consumers. Missing, incompatible and cyclic packages stay inactive. */
export function activePackages<T extends PackageState>(packages: Iterable<T>): Map<string, T> {
  const states = new Map(Array.from(packages, (pkg) => [pkg.manifest.name, pkg]));
  const seen = new Set<string>();
  const active = new Map<string, T>();
  function visit(name: string): T | undefined {
    if (seen.has(name)) return active.get(name);
    seen.add(name);
    const app = states.get(name);
    if (app && !app.disabled && !dependencyProblem(app, visit)) {
      active.set(name, app);
      return app;
    }
  }
  for (const name of states.keys()) visit(name);
  return active;
}
