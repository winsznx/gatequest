"use client";

import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { IconSpinner, IconWallet } from "@/components/ui/icons";
import { Notice } from "@/components/ui/notice";
import type { WalletInfo } from "@/lib/wallet";
import { keepFocusIn } from "./step-focus";

/**
 * EIP-6963 asks for a data URI. Anything else, such as a web address that would let the
 * announcing script count page views, gets the generic wallet icon instead.
 */
function isImageData(icon: string | null): icon is string {
  return icon?.startsWith("data:image/") ?? false;
}

function WalletIcon({ icon }: { icon: string | null }): ReactElement {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center">
      {isImageData(icon) ? (
        // biome-ignore lint/performance/noImgElement: a wallet's own data URI icon; next/image has nothing to optimise or fetch, and an <img> never runs script inside an SVG
        <img
          src={icon}
          alt=""
          width={24}
          height={24}
          className="size-6 rounded-chip"
        />
      ) : (
        <IconWallet />
      )}
    </span>
  );
}

export interface WalletPickerProps {
  /** null while the page is still asking wallets to announce themselves. */
  wallets: readonly WalletInfo[] | null;
  /** The wallet being connected, and what it has been asked to do. */
  busy: { uuid: string; label: string } | null;
  /** What the wallet will sign: "the tape-out". */
  what: string;
  onPick: (wallet: WalletInfo) => void;
  onLookAgain: () => void;
}

/**
 * The browser wallets on this page. Each wallet names itself, and any script on the page could
 * announce any name, so names are shown as plain text and nothing else is taken from them.
 */
export function WalletPicker({
  wallets,
  busy,
  what,
  onPick,
  onLookAgain,
}: WalletPickerProps): ReactElement {
  if (wallets === null) {
    // The flow's status line announces the search, so this line is not a live region itself.
    return (
      <div className="flex items-center gap-2 text-graphite">
        <IconSpinner className="shrink-0" />
        Looking for browser wallets on this page
      </div>
    );
  }
  if (wallets.length === 0) {
    return (
      <Notice
        tone="caution"
        title="No browser wallet found"
        action={<Button onClick={keepFocusIn(onLookAgain)}>Look again</Button>}
      >
        Signing {what} needs a wallet extension in this browser that can use X
        {"\u00a0"}Layer. Install or unlock one, then look again.
      </Notice>
    );
  }
  return (
    // Wallets choose their own names, so the column never grows past the dialog to fit one.
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {wallets.map((wallet) => {
        const connecting = busy?.uuid === wallet.uuid;
        return (
          <li key={wallet.uuid} className="min-w-0">
            <Button
              size="lg"
              className="w-full justify-start"
              icon={<WalletIcon icon={wallet.icon} />}
              loading={connecting}
              loadingLabel={
                busy ? (
                  <span className="min-w-0 truncate">{busy.label}</span>
                ) : undefined
              }
              disabled={busy !== null && !connecting}
              onClick={() => onPick(wallet)}
            >
              <span className="min-w-0 truncate">Connect {wallet.name}</span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
