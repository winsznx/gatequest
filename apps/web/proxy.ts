import { type NextRequest, NextResponse } from "next/server";
import { isWorkshopId, UNKNOWN_WORKSHOP } from "@/lib/play-routes";

function segment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    // A malformed escape names no workshop either.
    return null;
  }
}

/**
 * /play/<id> for an id that names no workshop is answered by one not-found page built ahead
 * (UNKNOWN_WORKSHOP), with a 404 status from the first byte. Rendering the id itself would
 * stream the route's 200 shell before the page could call notFound(), and would write a page
 * for every stray id to the server's cache.
 */
export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname === "/") return benchLink(request);
  const [, , raw = ""] = request.nextUrl.pathname.split("/");
  const id = segment(raw);
  if (id === UNKNOWN_WORKSHOP || (id !== null && isWorkshopId(id))) {
    return NextResponse.next();
  }
  // Built on request.url, not nextUrl: nextUrl renames 127.0.0.1 to localhost, and a
  // rewrite to another origin than the request's is sent out as a proxied fetch.
  return NextResponse.rewrite(
    new URL(`/play/${UNKNOWN_WORKSHOP}${request.nextUrl.search}`, request.url),
  );
}

/**
 * Links shared before the home page became the landing page opened the module bench at
 * /?module= or /?cpu=&id=. They now live at /bench, so such a link is sent there unchanged.
 */
function benchLink(request: NextRequest): NextResponse {
  const { searchParams, search } = request.nextUrl;
  if (!searchParams.has("module") && !searchParams.has("cpu")) {
    return NextResponse.next();
  }
  return NextResponse.redirect(new URL(`/bench${search}`, request.url), 308);
}

export const config = {
  matcher: ["/", "/play/:missionId"],
};
