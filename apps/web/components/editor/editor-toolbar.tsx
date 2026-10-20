import type { ModuleBinding } from "@gatequest/logic";
import {
  type KeyboardEvent,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { truncateMiddle } from "@/components/ui/hex-value";
import { IconButton } from "@/components/ui/icon-button";
import {
  IconChevronDown,
  IconChip,
  IconFitView,
  IconList,
  IconMinus,
  IconNand,
  IconPlus,
  IconRedo,
  IconTrash,
  IconUndo,
} from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/tooltip";

/** Board controls get a finger-sized target on a phone; 32px stays for a pointer. */
const PHONE_TARGET = "max-sm:size-11";

export interface DeleteAction {
  enabled: boolean;
  /** Accessible name, such as "Delete NAND 2". */
  label: string;
  /** Tooltip text; says why when deleting is not possible. */
  hint: string;
}

interface EditorToolbarProps {
  readOnly: boolean;
  palette: { nand: boolean; modules: ModuleBinding[] };
  canUndo: boolean;
  canRedo: boolean;
  deleteAction: DeleteAction;
  listMode: boolean;
  onAddNand: () => void;
  onAddModule: (module: ModuleBinding) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onListModeChange: (listMode: boolean) => void;
}

function moduleKey(module: ModuleBinding): string {
  return `${module.chainId}:${module.cpu}:${module.circuitId}`;
}

function ModuleMenu({
  modules,
  onPick,
}: {
  modules: ModuleBinding[];
  onPick: (module: ModuleBinding) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsidePress(event: PointerEvent): void {
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target)
      )
        return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () =>
      document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open]);

  function close(): void {
    setOpen(false);
    buttonRef.current?.focus();
  }

  /** Escape closes the menu from its button or any item, and claims the key so the board keeps its picked pin. */
  function closeOnEscape(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <Button
        ref={buttonRef}
        size="sm"
        icon={<IconChip />}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
        onKeyDown={closeOnEscape}
      >
        Modules
        <IconChevronDown />
      </Button>
      {open && (
        <div
          id={menuId}
          className="absolute top-full left-0 z-20 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-control border border-rule bg-paper p-1 shadow-lift"
        >
          <p className="px-2 pt-1.5 pb-1 text-meta-sm text-graphite">
            Add a module
          </p>
          <ul>
            {modules.map((module) => (
              <li key={moduleKey(module)}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2.5 rounded-chip px-2 py-2 text-left hover:bg-tray"
                  onKeyDown={closeOnEscape}
                  onClick={() => {
                    onPick(module);
                    close();
                  }}
                >
                  <IconChip
                    size={18}
                    className="mt-0.5 shrink-0 text-graphite"
                  />
                  <span className="min-w-0">
                    <span className="block text-control text-ink">
                      {module.label}{" "}
                      <span className="font-mono text-meta-sm text-graphite">
                        #{module.circuitId}
                      </span>
                    </span>
                    <span className="block text-meta-sm text-graphite">
                      {module.nIn} in, {module.nOut} out on processor{" "}
                      <span className="font-mono">
                        {truncateMiddle(module.cpu)}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The palette and edit controls above the wiring board. */
export function EditorToolbar({
  readOnly,
  palette,
  canUndo,
  canRedo,
  deleteAction,
  listMode,
  onAddNand,
  onAddModule,
  onUndo,
  onRedo,
  onDelete,
  onListModeChange,
}: EditorToolbarProps): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1 border-rule border-b bg-tray px-2 py-1.5">
      {!readOnly && palette.nand && (
        <Tooltip
          content="Place a NAND gate"
          shortcut={["N"]}
          describe={false}
          side="bottom"
        >
          <Button
            size="sm"
            icon={<IconNand />}
            aria-keyshortcuts="N"
            onClick={onAddNand}
          >
            Add NAND
          </Button>
        </Tooltip>
      )}
      {!readOnly && palette.modules.length > 0 && (
        <ModuleMenu modules={palette.modules} onPick={onAddModule} />
      )}
      <div className="ml-auto flex items-center gap-0.5">
        {!readOnly && (
          <>
            <IconButton
              size="sm"
              className={PHONE_TARGET}
              label="Undo"
              shortcut={["Mod", "Z"]}
              tooltipSide="bottom"
              disabled={!canUndo}
              onClick={onUndo}
            >
              <IconUndo />
            </IconButton>
            <IconButton
              size="sm"
              className={PHONE_TARGET}
              label="Redo"
              shortcut={["Shift", "Mod", "Z"]}
              tooltipSide="bottom"
              disabled={!canRedo}
              onClick={onRedo}
            >
              <IconRedo />
            </IconButton>
            <IconButton
              size="sm"
              className={PHONE_TARGET}
              label={deleteAction.label}
              tooltip={deleteAction.hint}
              shortcut={deleteAction.enabled ? ["Delete"] : undefined}
              tooltipSide="bottom"
              disabled={!deleteAction.enabled}
              onClick={onDelete}
            >
              <IconTrash />
            </IconButton>
            <span aria-hidden="true" className="mx-1 h-5 w-px bg-rule" />
          </>
        )}
        <IconButton
          size="sm"
          className={PHONE_TARGET}
          label="List view"
          tooltip={
            listMode
              ? "Back to the board"
              : "Wire with menus instead of the board"
          }
          tooltipSide="bottom"
          pressed={listMode}
          onClick={() => onListModeChange(!listMode)}
        >
          <IconList />
        </IconButton>
      </div>
    </div>
  );
}

/** Zoom buttons floating in the board's corner, where the view they change is. */
export function ZoomControls({
  onZoomIn,
  onZoomOut,
  onFit,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}): ReactElement {
  return (
    <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-control border border-rule bg-paper p-0.5">
      <IconButton
        size="sm"
        className={PHONE_TARGET}
        label="Zoom out"
        shortcut={["-"]}
        onClick={onZoomOut}
      >
        <IconMinus />
      </IconButton>
      <IconButton
        size="sm"
        className={PHONE_TARGET}
        label="Zoom in"
        shortcut={["+"]}
        onClick={onZoomIn}
      >
        <IconPlus />
      </IconButton>
      <IconButton
        size="sm"
        className={PHONE_TARGET}
        label="Fit the circuit"
        shortcut={["0"]}
        onClick={onFit}
      >
        <IconFitView />
      </IconButton>
    </div>
  );
}
