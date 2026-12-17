import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setPonteSides, type PonteSide } from "@/modules/settings/store";
import { Delete02Icon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { SectionHeader } from "../components/SectionHeader";

let keySeq = 0;
const nextKey = () => `ponte-side-${keySeq++}`;

type Draft = PonteSide & { key: string };

const BLANK: PonteSide = {
  name: "",
  host: "",
  user: "",
  port: "22",
  cmd: "",
  timeoutMs: 120000,
  cwdMap: [],
};

function withKeys(sides: PonteSide[]): Draft[] {
  return sides.map((s) => ({ ...s, key: nextKey() }));
}

function cwdMapToText(rules: { from: string; to: string }[]): string {
  return rules.map((r) => `${r.from}=>${r.to}`).join("\n");
}

function textToCwdMap(value: string): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const line of value.split("\n")) {
    const i = line.indexOf("=>");
    if (i <= 0) continue;
    const from = line.slice(0, i).trim();
    const to = line.slice(i + 2).trim();
    if (from && to) out.push({ from, to });
  }
  return out;
}

/** Bridge to another micah machine: the `@<name>` prefix in the block input
 * sends the message over ssh to that side's headless micah. Empty config =
 * the bridge is off (it never intercepts a line). */
export function BridgeSection() {
  const sides = usePreferencesStore((s) => s.ponteSides);
  const [draft, setDraft] = useState<Draft[]>(() => withKeys(sides));
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft(withKeys(sides));
  }, [sides]);

  const update = (key: string, patch: Partial<PonteSide>) => {
    setDraft((d) => d.map((s) => (s.key === key ? { ...s, ...patch } : s)));
    setSaved(false);
  };

  const save = async () => {
    await setPonteSides(draft.map(({ key: _key, ...side }) => side));
    setSaved(true);
  };

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title="Bridge"
        description="Talk to the micah of another machine from any blocks tab: @<name> <message> in the input. Empty list = bridge off."
      />
      {draft.length === 0 && (
        <p className="text-[11.5px] text-muted-foreground">
          No sides configured. The bridge is off.
        </p>
      )}
      {draft.map((side) => (
        <div
          key={side.key}
          className="flex flex-col gap-2 rounded-lg border border-border/60 bg-card/60 p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium">
              @{side.name || "name"}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraft((d) => d.filter((s) => s.key !== side.key));
                setSaved(false);
              }}
            >
              <HugeiconsIcon icon={Delete02Icon} size={14} />
              Remove
            </Button>
          </div>
          <div className="grid grid-cols-4 gap-2">
            <Field label="Name (the @address)">
              <Input
                aria-label="Bridge side name"
                value={side.name}
                onChange={(e) => update(side.key, { name: e.target.value })}
                placeholder="laptop"
              />
            </Field>
            <Field label="Host">
              <Input
                aria-label="Bridge side host"
                value={side.host}
                onChange={(e) => update(side.key, { host: e.target.value })}
                placeholder="100.64.0.10"
              />
            </Field>
            <Field label="User">
              <Input
                aria-label="Bridge side user"
                value={side.user}
                onChange={(e) => update(side.key, { user: e.target.value })}
                placeholder="you"
              />
            </Field>
            <Field label="Port">
              <Input
                aria-label="Bridge side port"
                value={side.port}
                onChange={(e) => update(side.key, { port: e.target.value })}
                placeholder="22"
              />
            </Field>
          </div>
          <Field label={'Remote command ({cwd} is the quoted path, optional)'}>
            <Input
              aria-label="Bridge remote command"
              value={side.cmd}
              onChange={(e) => update(side.key, { cmd: e.target.value })}
              placeholder="micah flash --model glm-5.3-flash -p --output-format json"
            />
            <span>
              Pin the model with --model (or MICAH_MODEL): without it, Windows
              sides may run the account's default model instead of flash.
            </span>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Timeout (ms)">
              <Input
                aria-label="Bridge timeout in milliseconds"
                value={String(side.timeoutMs)}
                onChange={(e) =>
                  update(side.key, { timeoutMs: Number(e.target.value) || 0 })
                }
              />
            </Field>
            <Field label="cwd map (one per line: this-path=>far-path, far path must exist)">
              <textarea
                aria-label="Bridge cwd map"
                className="min-h-16 rounded-md border border-input bg-transparent px-2 py-1.5 text-[12px]"
                value={cwdMapToText(side.cwdMap)}
                onChange={(e) =>
                  update(side.key, { cwdMap: textToCwdMap(e.target.value) })
                }
              />
            </Field>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setDraft((d) => [...d, { ...BLANK, key: nextKey() }]);
            setSaved(false);
          }}
        >
          <HugeiconsIcon icon={PlusSignIcon} size={14} />
          Add side
        </Button>
        <Button size="sm" onClick={() => void save()}>
          Save
        </Button>
        {saved && (
          <span className="text-[11px] text-muted-foreground">Saved.</span>
        )}
      </div>
    </div>
  );
}


function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[10.5px] text-muted-foreground">
      <span>{label}</span>
      {children}
    </div>
  );
}
