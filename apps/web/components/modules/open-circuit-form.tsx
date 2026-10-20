"use client";

import { useRouter } from "next/navigation";
import {
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { Button } from "@/components/ui/button";
import { cx } from "@/components/ui/class-names";
import { IconFault } from "@/components/ui/icons";
import {
  circuitPath,
  parseCircuitId,
  parseProcessorAddress,
} from "./circuit-target";

interface FieldProps {
  id: string;
  label: string;
  hint: ReactNode;
  error: string | undefined;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  placeholder: string;
  inputMode: "text" | "numeric";
}

function Field({
  id,
  label,
  hint,
  error,
  value,
  onChange,
  inputRef,
  placeholder,
  inputMode,
}: FieldProps): ReactElement {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-control text-ink">
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        value={value}
        onChange={onChange}
        inputMode={inputMode}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={error !== undefined || undefined}
        aria-describedby={error ? `${errorId} ${hintId}` : hintId}
        className={cx(
          "mt-1.5 h-10 w-full rounded-control border bg-paper px-3 font-mono text-control text-ink transition-colors duration-150 placeholder:text-graphite",
          error ? "border-fault-ink" : "border-rule hover:border-graphite/60",
        )}
      />
      {error ? (
        <p
          id={errorId}
          className="mt-1.5 flex gap-1.5 text-meta text-fault-ink"
        >
          <IconFault size={16} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      <p id={hintId} className="mt-1.5 text-meta text-graphite">
        {hint}
      </p>
    </div>
  );
}

interface FieldErrors {
  cpu?: string;
  id?: string;
}

/** Opens /m/<cpu>/<id> for any circuit, once both fields parse. */
export function OpenCircuitForm(): ReactElement {
  const router = useRouter();
  const baseId = useId();
  const [cpu, setCpu] = useState("");
  const [circuitId, setCircuitId] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [opening, startOpening] = useTransition();
  const cpuInput = useRef<HTMLInputElement>(null);
  const idInput = useRef<HTMLInputElement>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const address = parseProcessorAddress(cpu);
    const id = parseCircuitId(circuitId);
    setErrors({
      cpu: address.ok ? undefined : address.error,
      id: id.ok ? undefined : id.error,
    });
    if (!address.ok) {
      cpuInput.current?.focus();
      return;
    }
    if (!id.ok) {
      idInput.current?.focus();
      return;
    }
    startOpening(() => {
      router.push(circuitPath(address.value, id.value));
    });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-start"
    >
      <Field
        id={`${baseId}-cpu`}
        label="Processor address"
        hint="The circuits contract of a TapeOut processor on X Layer."
        error={errors.cpu}
        value={cpu}
        onChange={(event) => {
          setCpu(event.target.value);
          if (errors.cpu) setErrors({ ...errors, cpu: undefined });
        }}
        inputRef={cpuInput}
        placeholder="0x…"
        inputMode="text"
      />
      <Field
        id={`${baseId}-id`}
        label="Circuit id"
        hint="A whole number from 1."
        error={errors.id}
        value={circuitId}
        onChange={(event) => {
          setCircuitId(event.target.value);
          if (errors.id) setErrors({ ...errors, id: undefined });
        }}
        inputRef={idInput}
        placeholder="1"
        inputMode="numeric"
      />
      <div className="sm:col-span-2">
        <Button
          type="submit"
          variant="primary"
          loading={opening}
          loadingLabel="Opening circuit page"
        >
          Open circuit page
        </Button>
      </div>
    </form>
  );
}
