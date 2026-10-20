import { notFound } from "next/navigation";
import type { ReactElement, ReactNode } from "react";

/**
 * The style guide shows made-up X Layer results under chain labels, so it exists for design
 * review in development only. A production build answers 404, which keeps true the site's
 * claim that a chain label always stands for a real X Layer answer.
 */
export default function StyleguideLayout({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  if (process.env.NODE_ENV === "production") notFound();
  return <>{children}</>;
}
