import type { Signal } from "@gatequest/logic";
import { type ReactElement, useState } from "react";
import { cx } from "@/components/ui/class-names";
import { styles } from "./scene-styles";

type Tone = "hi" | "lo" | "floating" | "fault";

const TONE_CLASS: Record<Tone, string> = {
  hi: styles.toneHi,
  lo: styles.toneLo,
  floating: styles.toneFloating,
  fault: styles.toneFault,
};

function toneOf(value: Signal, fault: boolean): Tone {
  if (fault) return "fault";
  if (value === null) return "floating";
  return value === 1 ? "hi" : "lo";
}

function isBinary(tone: Tone): boolean {
  return tone === "hi" || tone === "lo";
}

interface SignalCableProps {
  /** Drawn from the signal's source to its destination, so a change travels that way. */
  d: string;
  value: Signal;
  /** The machine stopped because results disagree: the cable shows a fault, not a value. */
  fault?: boolean;
  /** Lets an output cable start once the input cable has reached the logic bay. */
  delayMs?: number;
}

interface Trail {
  tone: Tone;
  previous: Tone;
  changes: number;
}

/**
 * A cable colored by the signal it carries. When the value flips between 0 and 1, the
 * new color runs along the cable instead of appearing everywhere at once.
 */
export function SignalCable({
  d,
  value,
  fault = false,
  delayMs = 0,
}: SignalCableProps): ReactElement {
  const tone = toneOf(value, fault);
  const [trail, setTrail] = useState<Trail>({
    tone,
    previous: tone,
    changes: 0,
  });
  if (trail.tone !== tone) {
    setTrail({ tone, previous: trail.tone, changes: trail.changes + 1 });
  }
  const travelling =
    trail.changes > 0 && isBinary(trail.previous) && isBinary(tone);

  return (
    <g>
      <path d={d} className={styles.cableCasing} />
      <path
        d={d}
        className={cx(
          styles.cableCore,
          TONE_CLASS[travelling ? trail.previous : tone],
        )}
      />
      {travelling ? (
        <path
          key={trail.changes}
          d={d}
          pathLength={1}
          className={cx(styles.cableCore, styles.cableWipe, TONE_CLASS[tone])}
          style={{ animationDelay: `${delayMs}ms` }}
        />
      ) : null}
    </g>
  );
}
