import React, { useCallback, useEffect, useState } from "react";
import { Delete, Lock, RotateCcw } from "lucide-react";
import { FocusGroup, Focusable } from "../focus/react";
import { Sheet } from "../../sdk/components";
import { useI18n } from "../i18n";

interface Props {
  id?: string;
  open: boolean;
  mode: "verify" | "set";
  title?: string;
  subtitle?: string;
  expectedPin?: string;
  onClose: () => void;
  onSuccess: (pin: string) => void;
}

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export const PinPadSheet: React.FC<Props> = ({
  id = "system-pin-pad",
  open,
  mode,
  title,
  subtitle,
  expectedPin = "",
  onClose,
  onSuccess
}) => {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValue("");
      setError(null);
    }
  }, [open, mode]);

  const submitPin = useCallback(
    (next: string) => {
      if (next.length !== 4) return;
      if (mode === "verify") {
        if (next === expectedPin) {
          setValue("");
          setError(null);
          onSuccess(next);
        } else {
          setError(t("pin.wrong"));
          setValue("");
        }
      } else {
        setValue("");
        setError(null);
        onSuccess(next);
      }
    },
    [mode, expectedPin, onSuccess, t]
  );

  const pushDigit = useCallback(
    (d: string) => {
      setError(null);
      setValue((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + d;
        if (next.length === 4) {
          window.setTimeout(() => submitPin(next), 120);
        }
        return next;
      });
    },
    [submitPin]
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        setValue((v) => v.slice(0, -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pushDigit]);

  return (
    <Sheet
      id={id}
      open={open}
      onClose={onClose}
      title={title || (mode === "verify" ? t("pin.titleVerify") : t("pin.titleSet"))}
      subtitle={subtitle || (mode === "verify" ? t("pin.subVerify") : t("pin.subSet"))}
    >
      <div className="pin-pad-wrap">
        <div className="pin-dots">
          <Lock className="pin-lock-icon" />
          {[0, 1, 2, 3].map((idx) => (
            <span key={idx} className={`pin-dot ${idx < value.length ? "is-filled" : ""}`} />
          ))}
        </div>

        <div className="pin-error t-caption">{error || " "}</div>

        <FocusGroup id={`${id}-grid`} className="pin-grid">
          {DIGITS.map((d, idx) => (
            <Focusable
              key={d}
              as="button"
              autoFocus={idx === 0}
              className="focusable pin-key t-title3 t-num"
              onSelect={() => pushDigit(d)}
            >
              {d}
            </Focusable>
          ))}
          <Focusable
            as="button"
            className="focusable pin-key is-action t-caption"
            onSelect={() => {
              setValue("");
              setError(null);
            }}
          >
            <RotateCcw />
            <span>{t("pin.clear")}</span>
          </Focusable>
          <Focusable
            as="button"
            className="focusable pin-key t-title3 t-num"
            onSelect={() => pushDigit("0")}
          >
            0
          </Focusable>
          <Focusable
            as="button"
            className="focusable pin-key is-action t-caption"
            onSelect={() => setValue((v) => v.slice(0, -1))}
          >
            <Delete />
            <span>⌫</span>
          </Focusable>
        </FocusGroup>
      </div>
    </Sheet>
  );
};
