import type { ComponentPropsWithoutRef } from "react";

type AdminPageFrameProps = ComponentPropsWithoutRef<"main"> & { reserveBottom?: boolean };

/** Provides the shared width and responsive spacing for admin routes. */
export function AdminPageFrame({ className, reserveBottom = false, ...props }: AdminPageFrameProps) {
  return (
    <main
      className={[
        "mx-auto flex min-h-dvh w-full max-w-7xl flex-col gap-6 px-4 pt-6 sm:px-6 sm:pt-8 lg:px-8",
        reserveBottom ? "pb-24 sm:pb-24 lg:pb-8" : "pb-6 sm:pb-8",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    />
  );
}
