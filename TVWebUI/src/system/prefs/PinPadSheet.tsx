import React, { useCallback, useEffect, useState } from "react";
import { Delete, Lock, RotateCcw } from "lucide-react";
import { FocusGroup, Focusable } from "../focus/react";
import { Sheet } from "../../sdk/components";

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
          setError("密码错误，请重试");
          setValue("");
        }
      } else {
        setValue("");
        setError(null);
        onSuccess(next);
      }
    },
    [mode, expectedPin, onSuccess]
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
      title={title || (mode === "verify" ? "请输入 4 位安全锁密码" : "设置 4 位安全锁密码")}
      subtitle={subtitle || (mode === "verify" ? "用于解锁系统设置或退出儿童模式" : "使用遥控器数字格或键盘输入 4 位数字")}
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
            <span>清空</span>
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
            <span>退格</span>
          </Focusable>
        </FocusGroup>
      </div>
    </Sheet>
  );
};
