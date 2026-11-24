import { useState } from "react";
import "./../styles/components/hexinput.scss";
import { namespace } from "./../styles/namespace";

const CSS_NS = namespace;

/** 清洗 HEX 输入：去掉 # 与非法字符，最多保留 6 位（支持透明度时 8 位） */
const cleanHex = (raw: string, allowAlpha: boolean): string =>
    (raw || "")
        .replace(/#/g, "")
        .replace(/[^0-9a-fA-F]/g, "")
        .slice(0, allowAlpha ? 8 : 6);

/** 标准化 HEX：3 位简写补全为 6 位，4 位简写补全为 8 位 */
const normalizeHex = (raw: string, allowAlpha: boolean): string => {
    const cleaned = cleanHex(raw, allowAlpha);
    return cleaned.length === (allowAlpha ? 4 : 3)
        ? cleaned
              .split("")
              .map((char) => char + char)
              .join("")
        : cleaned;
};

export interface HexInputProps {
    value: string; // 颜色值，可带 #，空字符串表示未设置
    onChange: (value: string) => void; // 规范化后回调："#rrggbb" / "#rrggbbaa" / ""
    allowAlpha?: boolean; // 是否支持 8 位透明度
    placeholder?: string;
    disabled?: boolean;
    className?: string;
    maxLength?: number;
}

/**
 * HEX 颜色输入框：自带 # 前缀，输入完整值时回写，失焦时补全简写、还原非法值
 */
export const HexInput = ({
    value,
    onChange,
    allowAlpha = false,
    placeholder = "十六进制颜色代码",
    disabled = false,
    className,
    maxLength,
}: HexInputProps) => {
    const current = normalizeHex(value, allowAlpha);
    const [text, setText] = useState(current);
    const [synced, setSynced] = useState(current);
    const targetLength = allowAlpha ? 8 : 6;

    // 外部颜色变化时（点选色板、拖动透明度等）同步输入框内容
    if (synced !== current) {
        setSynced(current);
        setText(current);
    }

    /** 只接受纯 HEX 输入，且输入完整值或简写值时才回写 */
    const isComplete = (raw: string) => {
        const hexOnly = raw.replace(/^#/, "");
        if (!/^[0-9a-fA-F]*$/.test(hexOnly)) {
            return false;
        }
        return allowAlpha ? hexOnly.length === 4 || hexOnly.length === 8 : hexOnly.length === 3 || hexOnly.length === 6;
    };

    return (
        <label className={`${CSS_NS}-hex-input-wrap${className ? " " + className : ""}`}>
            <span className={`${CSS_NS}-hex-input-prefix`}>#</span>
            <input
                className={`${CSS_NS}-hex-input`}
                type="text"
                value={text}
                placeholder={placeholder}
                maxLength={maxLength ?? (allowAlpha ? 9 : 7)}
                disabled={disabled}
                spellCheck={false}
                autoComplete="off"
                aria-label="十六进制颜色代码"
                onChange={(event) => {
                    const raw = event.target.value;
                    setText(raw);
                    if (!raw) {
                        onChange("");
                        return;
                    }
                    if (isComplete(raw)) {
                        onChange(`#${normalizeHex(raw, allowAlpha)}`);
                    }
                }}
                onBlur={(event) => {
                    const hex = normalizeHex(event.target.value, allowAlpha);
                    if (!hex) {
                        setText("");
                        onChange("");
                        return;
                    }
                    if (hex.length !== targetLength) {
                        setText(current); // 非法长度还原为上次的合法值
                        return;
                    }
                    setText(hex);
                    onChange(`#${hex}`);
                }}
            />
        </label>
    );
};
