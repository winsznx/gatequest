import type { ReactElement, ReactNode } from "react";
import { moduleLinkKey, parseModuleLink } from "@/lib/module-machine";
import { HomeWorkbench } from "./home-workbench";

export type HomeSearchParams = Record<string, string | string[] | undefined>;

/** The first value of a query parameter, as URLSearchParams.get reads it. */
function firstValue(value: string | string[] | undefined): string | null {
  if (value === undefined) return null;
  return typeof value === "string" ? value : (value[0] ?? null);
}

/**
 * Reads ?module= or ?cpu=&id= from the home page's own search params and starts the bench
 * with what they name. Those params belong to this page, so they stay put while Next keeps
 * the page hidden behind another route. A different link remounts the bench rather than
 * patching its state. Search params are only known per request, so this renders inside a
 * Suspense boundary.
 */
export async function HomeWorkbenchFromLink({
  intro,
  searchParams,
}: {
  intro: ReactNode;
  searchParams: Promise<HomeSearchParams>;
}): Promise<ReactElement> {
  const params = await searchParams;
  const link = parseModuleLink((name) => firstValue(params[name]));
  return <HomeWorkbench key={moduleLinkKey(link)} intro={intro} link={link} />;
}
