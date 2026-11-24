import { bindClick, bindNodeMove, calcRemainingMSecs, detectedPrecision, findOne, lockElementInteraction, precisionToStep } from "minutool";
import type { ComponentType, ReactNode } from "react";
import { Children, forwardRef, isValidElement, useEffect, useImperativeHandle, useRef, useState } from "react";
import ReactDOM from "react-dom";
import "./../styles/common.module.scss";
import "./../styles/components/dialog.scss";
import { namespace } from "./../styles/namespace";
import { mountReactNode, textTranslate } from "./../utils.tsx";
import { Clickable, NormalButton } from ".//Button";

const CSS_NS = namespace;
const TITLE_CLASS_NAME = `${CSS_NS}-dialog-title`;
const TOP_CLOSER_CLASS_NAME = `${CSS_NS}-dialog-close-btn`;
const CONTENT_CLASS_NAME = `${CSS_NS}-dialog-content`;
const ACTION_CLASS_NAME = `${CSS_NS}-dialog-actions`;
const MASKER_CLASS_NAME = `${CSS_NS}-dialog-masker`;
const HEADER_EXTRA_CLASS_NAME = `${CSS_NS}-dialog-header-extra`;
/** 顶部附加区域整体下移量，配合 transform 让对话框为其让出空间 */
const HEADER_EXTRA_SHIFT_VAR = `--${CSS_NS}-dialog-header-shift`;

/** 窗口尺寸变化后，拖动过的对话框与视口边缘保留的最小间距 */
const VIEWPORT_EDGE_GAP = 8;
/** 顶部附加区域与视口顶部之间预留的间距（px） */
const HEADER_EXTRA_VIEWPORT_GAP = 8;

/**
 * 对话框大小
 */
export const DIALOG_SIZE_SMALL = "24em";
export const DIALOG_SIZE_NORMAL = "32em";
export const DIALOG_SIZE_LARGE = "60em";
export const DIALOG_SIZE_XLARGE = "80em";
export const DIALOG_SIZE_FULL = "90vw";

const DialogTitleSymbol = Symbol("DialogTitle");
const DialogContentSymbol = Symbol("DialogContent");
const DialogActionSymbol = Symbol("DialogAction");
const DialogHeaderExtraSymbol = Symbol("DialogHeaderExtra");

/** 对话框初始位置；数字按 px 处理，字符串按 CSS 长度处理 */
export interface DialogPosition {
    top?: string | number | null;
    left?: string | number | null;
    right?: string | number | null;
    bottom?: string | number | null;
}

/** initPosition 的取值：位置对象，或返回位置对象的函数（函数在每次打开时求值） */
export type DialogInitPosition = DialogPosition | (() => DialogPosition | null) | null;

/** 对话框公共属性：所有对话框组件（含 showComponent 包装的业务组件）共有的受控显隐状态 */
export interface CommonDialogProps {
    open: boolean; // 是否打开
    setOpen: (open: boolean) => void; // 设置打开状态
}

export interface DialogProps extends CommonDialogProps {
    children?: ReactNode | string;
    modal?: boolean;

    className?: string;
    maxHeight?: string | number | null;
    maxWidth?: string | number | null;
    width?: string | null;
    autoFocus?: boolean;
    moveable?: boolean;
    /** 拖动过程中的回调，参数为对话框当前视口坐标 */
    onMove?: (x: number, y: number) => void;
    /** 拖动结束时的回调，参数为对话框最终视口坐标（未发生移动时不触发） */
    onMoveEnd?: (x: number, y: number) => void;
    clickMaskerToClose?: boolean;
    showTopCloser?: boolean;
    escClose?: boolean;

    /**
     * 初始位置（top / left / right / bottom）；未传入的方向保持居中，仅初始化时生效，拖动后使用实际位置。
     * 支持传对象或返回对象的函数：函数在每次打开时求值，适合直接读取 useLocalStorage 等外部状态
     */
    initPosition?: DialogInitPosition;
}

interface DialogTitleProps {
    children?: ReactNode;
    className?: string;
}

interface DialogContentProps {
    children?: ReactNode;
    iframeSrc?: string;
    className?: string;
    maxHeight?: string | number | null;
    maxWidth?: string | number | null;
}

interface DialogIframeProps {
    iframeSrc?: string;
}

interface DialogActionProps {
    children?: ReactNode;
    className?: string;
    align?: "left" | "center" | "right";
    gap?: string | number;
}

interface DialogHeaderExtraProps {
    children?: ReactNode;
    className?: string;
}

/**
 * 递归检查子节点中是否存在 iframeSrc 属性（Dialog.Content 的 iframe 模式）
 * @param node - 待检查的 React 节点
 */
const hasIframeSrc = (node: ReactNode): boolean => {
    let found = false;
    Children.forEach(node, (child) => {
        if (found || !isValidElement(child)) {
            return;
        }
        const props = child.props as DialogContentProps & { children?: ReactNode };
        found = !!props.iframeSrc || hasIframeSrc(props.children);
    });
    return found;
};

type CSSLength = string | number | null | undefined;

/**
 * 把尺寸参数转为 CSS 长度；数字按 px 处理，空值表示未指定
 * @param value - 尺寸参数
 */
const toCssLength = (value: CSSLength): string | null => {
    if (value === null || value === undefined || value === "") {
        return null;
    }
    return typeof value === "number" ? `${value}px` : value;
};

/**
 * 生成初始位置的 CSS 变量：只覆盖显式传入的方向，未传入的方向继续沿用样式表中的居中值
 * @param initPosition - 初始位置
 */
const buildInitPositionStyle = (initPosition?: DialogPosition | null): Record<string, string> => {
    const top = toCssLength(initPosition?.top);
    const left = toCssLength(initPosition?.left);
    const right = toCssLength(initPosition?.right);
    const bottom = toCssLength(initPosition?.bottom);
    const style: Record<string, string> = {};

    if (left !== null || right !== null) {
        style[`--${CSS_NS}-dialog-init-left`] = left ?? "auto";
        style[`--${CSS_NS}-dialog-init-right`] = right ?? "auto";
        // 用 0% 而不是 0：transform 里的位移需要和 HeaderExtra 的 px 偏移相加
        style[`--${CSS_NS}-dialog-init-translate-x`] = "0%";
    }
    if (top !== null || bottom !== null) {
        style[`--${CSS_NS}-dialog-init-top`] = top ?? "auto";
        style[`--${CSS_NS}-dialog-init-bottom`] = bottom ?? "auto";
        style[`--${CSS_NS}-dialog-init-translate-y`] = "0%";
    }
    return style;
};

/**
 * 在显示对话框前写入初始位置；函数形式的 initPosition 在这里求值，保证每次打开都读取最新值
 * @param dlg - 对话框元素
 * @param initPosition - 初始位置或返回初始位置的函数
 */
const applyInitPositionStyle = (dlg: HTMLDialogElement, initPosition?: DialogInitPosition): void => {
    const resolved = typeof initPosition === "function" ? initPosition() : initPosition;
    Object.entries(buildInitPositionStyle(resolved)).forEach(([name, value]) => {
        dlg.style.setProperty(name, value);
    });
};

/**
 * 计算 HeaderExtra 的排布：空间不足时先压缩对话框、再整体下移，极端情况才限制附加区域高度，
 * 保证附加区域顶部始终不超出屏幕
 * @param dlg - 对话框元素
 * @param headerExtraEl - 顶部附加区域元素
 * @returns 重新排布的函数
 */
const createHeaderExtraLayout = (dlg: HTMLDialogElement, headerExtraEl: HTMLElement) => {
    const initialMaxHeight = dlg.style.maxHeight;
    let appliedShift = 0;

    const applyShift = (shift: number, positionedByStyle: boolean, rect: DOMRect): void => {
        if (positionedByStyle) {
            dlg.style.top = `${rect.top + shift}px`;
        } else {
            dlg.style.setProperty(HEADER_EXTRA_SHIFT_VAR, `${shift}px`);
        }
    };

    return (): void => {
        // 拖动后位置已落地为 left/top（transform 为 none）时只能改 top，否则通过 transform 变量位移
        const positionedByStyle = dlg.style.transform === "none";
        // 先撤销上一次的排布结果，避免位移与高度限制反复累加
        if (positionedByStyle) {
            dlg.style.top = `${dlg.getBoundingClientRect().top - appliedShift}px`;
        } else {
            dlg.style.setProperty(HEADER_EXTRA_SHIFT_VAR, "0px");
        }
        appliedShift = 0;
        dlg.style.maxHeight = initialMaxHeight;

        // 不受 max-height 影响的实际内容高度，间距取元素自身的下外边距
        const headerHeight = headerExtraEl.scrollHeight;
        const gap = parseFloat(getComputedStyle(headerExtraEl).marginBottom) || 0;
        const neededHeight = headerHeight + gap;
        const availableHeight = window.innerHeight - HEADER_EXTRA_VIEWPORT_GAP * 2 - neededHeight;

        let rect = dlg.getBoundingClientRect();
        if (rect.top - HEADER_EXTRA_VIEWPORT_GAP < neededHeight && rect.height > availableHeight) {
            // 上下都没有余量时先压缩对话框，让「对话框 + 附加区域」能完整放进视口
            dlg.style.maxHeight = `${Math.max(0, availableHeight)}px`;
            rect = dlg.getBoundingClientRect();
        }

        const topSpace = rect.top - HEADER_EXTRA_VIEWPORT_GAP;
        let shift = 0;
        if (topSpace < neededHeight) {
            const bottomSpace = Math.max(0, window.innerHeight - rect.bottom - HEADER_EXTRA_VIEWPORT_GAP);
            shift = Math.min(neededHeight - topSpace, bottomSpace);
        }
        if (shift > 0) {
            applyShift(shift, positionedByStyle, rect);
        }
        appliedShift = shift;

        // 极端情况下（视口过小）仍放不下，再限制附加区域自身高度
        const clippedHeight = neededHeight - topSpace - shift;
        headerExtraEl.style.maxHeight = clippedHeight > 0 ? `${Math.max(0, headerHeight - clippedHeight)}px` : "";
    };
};

/**
 * 对话框主组件
 * @param children - 对话框的子组件；顶部附加区域用 Dialog.HeaderExtra 传入；内容里带 iframeSrc（Dialog.Content 的 iframe 模式）时自动追加 `-dialog-iframe` 类名
 * @param open - 是否打开对话框
 * @param setOpen - 设置对话框打开状态的函数
 * @param ref - 对话框的引用
 * @param className - 对话框的自定义类名
 * @param maxHeight - 对话框内容的最大高度
 * @param maxWidth - 对话框内容的最大宽度
 * @param width - 对话框的宽度
 * @param autoFocus - 是否自动聚焦第一个可聚焦元素
 * @param modal - 是否为模态对话框
 * @param moveable - 是否允许拖动对话框
 * @param onMove - 拖动过程中的回调，参数为对话框当前视口坐标 (x, y)
 * @param onMoveEnd - 拖动结束时的回调，参数为对话框最终视口坐标 (x, y)
 * @param clickMaskerToClose - 是否允许点击遮罩层关闭对话框
 * @param showTopCloser - 是否显示右上角的关闭按钮
 * @param escClose - 是否允许按 Esc 关闭对话框（默认 true）；焦点在对话框内且不在输入框里、右上角有关闭按钮时才生效
 * @param initPosition - 初始位置（top / left / right / bottom）或返回初始位置的函数；未传入的方向保持居中，仅初始化时生效
 */
const DialogImpl = forwardRef<HTMLDialogElement, DialogProps>(function Dialog(
    {
        children,
        open,
        setOpen,
        moveable = false,
        onMove,
        onMoveEnd,
        showTopCloser = true,
        className = "",
        maxHeight = null,
        maxWidth = null,
        autoFocus = false,
        width = null,
        modal = true,
        clickMaskerToClose = false,
        escClose = true,
        initPosition = null,
    },
    ref,
) {
    const dlgRef = useRef<HTMLDialogElement | null>(null);
    // setOpen 可能每次渲染都是新函数（命令式包装器即如此），用 ref 让事件回调始终调用最新实现
    const setOpenRef = useRef(setOpen);
    setOpenRef.current = setOpen;
    // onMove / onMoveEnd 同理：用 ref 避免父组件重建回调时重新绑定拖动（会重置位置）
    const onMoveRef = useRef(onMove);
    onMoveRef.current = onMove;
    const onMoveEndRef = useRef(onMoveEnd);
    onMoveEndRef.current = onMoveEnd;

    useImperativeHandle(ref, () => dlgRef.current!, []);

    // 依赖只取「会改变绑定方式」的开关：父组件每次渲染都重建绑定会把拖动后的位置重置回居中
    useEffect(() => {
        if (!open || !dlgRef.current) return;
        const dlg = dlgRef.current;
        // 只在未显示时应用初始位置：effect 因其他依赖重跑时不会把拖动后的位置重置
        if (!dlg.open) {
            applyInitPositionStyle(dlg, initPosition);
        }
        dlg.show();
        const cleanup: (() => void)[] = [];
        // 顶部附加区域的排布函数，拖动结束后需要重新计算（对话框可能被拖到贴顶的位置）
        let layoutHeaderExtra: (() => void) | null = null;
        if (autoFocus) {
            focusFirstElement(dlgRef.current);
        }
        // 标题/关闭按钮/遮罩的选择器全站相同，查找必须限定在本对话框内：全局查找会命中 DOM 中
        // 第一个打开的对话框，导致「拖这个对话框的标题把另一个对话框一起拖走」「点这个对话框的
        // 关闭按钮把另一个也关掉」
        const titleEl = findOne(`.${TITLE_CLASS_NAME}`, dlg) as HTMLElement | null;
        if (moveable && titleEl) {
            let movePointerId: number | null = null;
            let moveOffsetX = 0;
            let moveOffsetY = 0;
            let hasMoved = false;
            let lastMoveX = 0;
            let lastMoveY = 0;

            const stopTracking = () => {
                movePointerId = null;
                hasMoved = false;
                window.removeEventListener("pointermove", onTrackMove);
                window.removeEventListener("pointerup", endTracking);
                window.removeEventListener("pointercancel", endTracking);
            };

            // 拖动结束（抬起或取消）时回调一次最终坐标，外部无需在 onMove 里持续存储
            const endTracking = () => {
                if (hasMoved) {
                    onMoveEndRef.current?.(lastMoveX, lastMoveY);
                }
                stopTracking();
                layoutHeaderExtra?.();
            };

            const onTrackMove = (event: PointerEvent) => {
                if (event.pointerId !== movePointerId) {
                    return;
                }
                lastMoveX = event.clientX - moveOffsetX;
                lastMoveY = event.clientY - moveOffsetY;
                hasMoved = true;
                onMoveRef.current?.(lastMoveX, lastMoveY);
            };

            // 在标题上按下即开始拖动，必须早于 bindNodeMove 的监听（这里挂在对话框的捕获阶段）先把当前
            // 位置落地：初始位置可能由 initPosition.right / bottom 或 translate 表达，只改 left/top 会二次定位。
            // 用 pointerdown 而不是 mousedown：bindNodeMove 会 preventDefault 掉 pointerdown，连带屏蔽 mousedown
            const onTitlePointerDown = (event: PointerEvent) => {
                const target = event.target as Element | null;
                if (event.button !== 0 || !target?.closest(`.${TITLE_CLASS_NAME}`)) {
                    return;
                }
                stopTracking();
                const rect = dlg.getBoundingClientRect();
                movePointerId = event.pointerId;
                moveOffsetX = event.clientX - rect.left;
                moveOffsetY = event.clientY - rect.top;
                hasMoved = false;
                materializePosition(dlg);
                window.addEventListener("pointermove", onTrackMove);
                window.addEventListener("pointerup", endTracking);
                window.addEventListener("pointercancel", endTracking);
            };

            dlg.addEventListener("pointerdown", onTitlePointerDown, true);
            cleanup.push(() => {
                stopTracking();
                dlg.removeEventListener("pointerdown", onTitlePointerDown, true);
            });
            cleanup.push(bindNodeMove(dlg, titleEl));
        }
        if (moveable) {
            // 窗口尺寸变化（含浏览器缩放）后把拖出视口的对话框夹回可见区域
            const onWindowResize = () => clampDialogIntoView(dlg);
            window.addEventListener("resize", onWindowResize);
            cleanup.push(() => window.removeEventListener("resize", onWindowResize));
        }
        if (showTopCloser) {
            const closerEl = findOne(`.${TOP_CLOSER_CLASS_NAME}`, dlg);
            if (closerEl) {
                cleanup.push(
                    bindClick(closerEl, () => {
                        setOpenRef.current(false);
                    }),
                );
            }
        }
        const headerExtraEl = findOne(`.${HEADER_EXTRA_CLASS_NAME}`, dlg) as HTMLElement | null;
        if (headerExtraEl) {
            const layout = createHeaderExtraLayout(dlg, headerExtraEl);
            layoutHeaderExtra = layout;
            layout();
            // 对话框或附加区域尺寸变化、窗口尺寸变化后重新排布
            const resizeObserver = new ResizeObserver(layout);
            resizeObserver.observe(dlg);
            resizeObserver.observe(headerExtraEl);
            window.addEventListener("resize", layout);
            cleanup.push(() => {
                resizeObserver.disconnect();
                window.removeEventListener("resize", layout);
            });
        }
        if (clickMaskerToClose) {
            // 遮罩与对话框同级（都在 dialog-wrap 内），故在父节点里查找
            const maskerEl = findOne(`.${MASKER_CLASS_NAME}`, dlg.parentElement ?? document);
            if (maskerEl) {
                cleanup.push(
                    bindClick(maskerEl, () => {
                        setOpenRef.current(false);
                    }),
                );
            }
        }
        // Esc 关闭：焦点在对话框内、且不在输入框里时才关（输入框里的 Esc 归控件自己消费，如清空输入）
        if (escClose && showTopCloser) {
            const onKeyDown = (event: KeyboardEvent) => {
                // 内层组件（菜单 / 下拉 / 选择器）已经处理过的 Esc 不再重复关闭本对话框
                if (event.key !== "Escape" || event.defaultPrevented) {
                    return;
                }
                const active = document.activeElement;
                if (active && dlg.contains(active) && !isInputElement(active)) {
                    setOpenRef.current(false);
                }
            };
            dlg.addEventListener("keydown", onKeyDown);
            cleanup.push(() => dlg.removeEventListener("keydown", onKeyDown));
        }

        return () => {
            cleanup.forEach((fn) => fn());
        };
        // initPosition 只在打开时读取一次（函数形式可能依赖外部状态），放进依赖会随 onMove 更新重跑并打断拖动
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, moveable, showTopCloser, clickMaskerToClose, autoFocus, escClose]);

    if (!open) {
        return null;
    }

    return ReactDOM.createPortal(
        <div className={`${CSS_NS}-dialog-wrap`} data-modal={modal}>
            <div className={MASKER_CLASS_NAME}></div>
            <dialog
                className={`${CSS_NS}-dialog${hasIframeSrc(children) ? ` ${CSS_NS}-dialog-iframe` : ""} ${className}`}
                style={{
                    width: width ?? undefined,
                    maxHeight: maxHeight ?? undefined,
                    maxWidth: maxWidth ?? undefined,
                }}
                ref={dlgRef}
                onClose={() => {
                    setOpen(false);
                }}
            >
                {showTopCloser && (
                    <Clickable
                        className={TOP_CLOSER_CLASS_NAME}
                        onClick={(e) => {
                            setOpen(false);
                        }}
                    />
                )}
                {children}
            </dialog>
        </div>,
        document.body,
    );
});

/**
 * 标题子组件
 * 可以通过 moveable 属性设置标题是否可拖动
 */
const Title = Object.assign(
    ({ children, ...props }: DialogTitleProps & React.HTMLAttributes<HTMLDivElement>) => {
        return (
            <div {...props} className={`${TITLE_CLASS_NAME} ${props?.className || ""}`}>
                {children}
            </div>
        );
    },
    { _type: DialogTitleSymbol },
);

/**
 * 顶部附加区域子组件：与对话框同宽，位于对话框上方，内容由业务自行实现
 */
const HeaderExtra = Object.assign(
    ({ children, className, ...props }: DialogHeaderExtraProps & React.HTMLAttributes<HTMLDivElement>) => {
        return (
            <div {...props} className={`${HEADER_EXTRA_CLASS_NAME} ${className || ""}`}>
                {children}
            </div>
        );
    },
    { _type: DialogHeaderExtraSymbol },
);

/**
 * 内容子组件
 */
const Content = Object.assign(
    ({ children, iframeSrc, ...props }: DialogContentProps & React.HTMLAttributes<HTMLDivElement>) => {
        return (
            <div {...props} className={`${CONTENT_CLASS_NAME} ${props.className || ""}`}>
                {iframeSrc && <iframe src={iframeSrc} className={`${CONTENT_CLASS_NAME}-iframe`} />}
                {children}
            </div>
        );
    },
    { _type: DialogContentSymbol },
);

/**
 * 操作按钮区域子组件
 */
const Action = Object.assign(
    ({ children, className, align = "right", gap = ".5em", ...props }: DialogActionProps & React.HTMLAttributes<HTMLDivElement>) => {
        return (
            <div {...props} className={`${ACTION_CLASS_NAME} ${className || ""}`} style={{ "--align": align, "--gap": gap } as React.CSSProperties}>
                {children}
            </div>
        );
    },
    { _type: DialogActionSymbol },
);

/** showDialog 的 content 既可以是 ReactNode，也可以是仅描述 iframe 地址的对象 */
const isIframeContent = (content: ReactNode | string | DialogIframeProps): content is DialogIframeProps =>
    typeof content === "object" && content !== null && "iframeSrc" in content;

/**
 * 显示自定义对话框
 * @param content - 对话框内容，可以是 ReactNode 或字符串
 * @param headerExtra - 对话框顶部的附加区域内容
 * @param onClose - 对话框关闭时的回调函数，返回 false 可阻止关闭
 * @param dlgProps - 其他 Dialog 组件的属性
 * @returns 卸载函数
 */
const showDialog = ({
    title,
    action,
    content,
    headerExtra,
    children,
    onClose,
    ...dlgProps
}: Partial<DialogProps> & {
    title?: ReactNode | string;
    children?: ReactNode | string;
    action?: ReactNode | string;
    headerExtra?: ReactNode | string;
    content?: ReactNode | string | DialogIframeProps;
    onClose?: () => boolean | void;
}) => {
    let destroy: (() => void) | null = null;
    function DialogWrapper() {
        const [open, setOpen] = useState(true);
        const handleSetOpen = (newOpen: boolean) => {
            if (!newOpen && onClose && onClose() === false) {
                return;
            }
            setOpen(newOpen);
        };
        useEffect(() => {
            !open && setTimeout(() => destroy?.(), 0);
        }, [open]);
        return (
            <Dialog {...dlgProps} open={open} setOpen={handleSetOpen}>
                {headerExtra && <Dialog.HeaderExtra>{headerExtra}</Dialog.HeaderExtra>}
                {title && <Dialog.Title>{title}</Dialog.Title>}
                {content && <Dialog.Content {...(isIframeContent(content) ? content : {})}>{isIframeContent(content) ? undefined : content}</Dialog.Content>}
                {action && <Dialog.Action>{action}</Dialog.Action>}
                {children}
            </Dialog>
        );
    }
    destroy = mountReactNode(<DialogWrapper />);
    return destroy;
};

/**
 * 显示 React 组件作为对话框
 */
const showDialogComponent = <P extends object>(
    DialogComponent: ComponentType<P & CommonDialogProps>,
    props: Omit<P, keyof CommonDialogProps> = {} as Omit<P, keyof CommonDialogProps>,
) => {
    const unmountRef: { current: (() => void) | null } = { current: null };
    const DialogWrapper = () => {
        const [open, setOpen] = useState(true);
        useEffect(() => {
            if (!open) {
                setTimeout(() => {
                    if (unmountRef.current) {
                        unmountRef.current();
                    }
                }, 0);
            }
        }, [open]);

        return <DialogComponent open={open} setOpen={setOpen} {...(props as P)} />;
    };

    unmountRef.current = mountReactNode(<DialogWrapper />);
    return unmountRef.current;
};

const showIframeDialog = ({ title = "", url, width = DIALOG_SIZE_NORMAL }: { title?: string; url: string; width?: string }) => {
    return showDialog({
        title,
        content: { iframeSrc: url } as DialogIframeProps,
        width,
    });
};

/**
 * 图片预览
 */
const showImgPreview = (src: string) => {
    let closer: (() => void) | null = null;
    closer = showDialog({
        title: "",
        content: (
            <img
                src={src}
                onClick={() => {
                    closer?.();
                }}
            />
        ),
        className: `${CSS_NS}-dialog-img-preview`,
    });
};

/**
 * 显示输入提示对话框
 */
const prompt = ({
    title = "",
    defaultValue = "" as string | number,
    onSubmit = null,
    type = "text",
    step = null,
    width = DIALOG_SIZE_SMALL,
    showTopCloser = true,
}: {
    title?: string;
    defaultValue?: string | number;
    onSubmit?: ((value: string) => Promise<unknown>) | null;
    type?: string;
    step?: string | number | null;
    width?: string | null;
    showTopCloser?: boolean;
} = {}) => {
    return new Promise<string | void>((resolve) => {
        const closerRef: { current: (() => void) | null } = { current: null };

        function DialogWrap() {
            const formRef = useRef<HTMLFormElement>(null);
            const elRef = useRef<HTMLInputElement>(null);
            const [inputValue, setInputValue] = useState(defaultValue);

            const doSubmit = () => {
                let val = elRef.current!.value;
                if (onSubmit) {
                    formRef.current &&
                        lockElementInteraction(formRef.current, (reset) => {
                            onSubmit(val)
                                .then(() => {
                                    resolve(val);
                                    closerRef.current?.();
                                })
                                .finally(reset);
                        });
                } else {
                    resolve(val);
                    closerRef.current?.();
                }
            };
            useEffect(() => {
                if (elRef.current) {
                    elRef.current.focus();
                }
            }, []);
            return (
                <Dialog
                    open={true}
                    setOpen={(open) => !open && closerRef.current?.()}
                    className={`${CSS_NS}-dialog-prompt`}
                    width={width}
                    showTopCloser={showTopCloser}
                >
                    <Dialog.Title>{title}</Dialog.Title>
                    <form
                        ref={formRef}
                        onSubmit={(e) => {
                            e.preventDefault();
                            doSubmit();
                            return false;
                        }}
                    >
                        <Dialog.Content>
                            <div className="pt-inputs">
                                {makeElement({
                                    type,
                                    defaultValue,
                                    step,
                                    ref: elRef,
                                    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setInputValue(e.target.value),
                                })}
                            </div>
                        </Dialog.Content>
                        <Dialog.Action>
                            <NormalButton
                                data-variant="confirm"
                                type="submit"
                                onClick={(e) => {
                                    e.preventDefault();
                                    doSubmit();
                                }}
                            >
                                确认
                            </NormalButton>
                            <NormalButton
                                data-variant="cancel"
                                type="button"
                                onClick={(e) => {
                                    e.preventDefault();
                                    closerRef.current?.();
                                }}
                            >
                                取消
                            </NormalButton>
                        </Dialog.Action>
                    </form>
                </Dialog>
            );
        }

        let closer: (() => void) | null = null;
        closer = showDialogComponent(DialogWrap);
        closerRef.current = closer;
    });
};

interface ProgressDialogProps {
    title: string;
    message?: string;
    canAbort?: boolean;
    remainTimesText?: string;
    autoClose?: boolean;
}

interface ProgressDialogRet {
    updater: (p: number, totalValue?: number) => void;
    isAborted: () => boolean;
    close: () => void;
}

/**
 * 将剩余秒数格式化为 `12秒` 或 `1分05秒`
 * @param secs - 剩余秒数
 */
const formatDuration = (secs: number) => {
    const minutes = Math.floor(secs / 60);
    const seconds = secs % 60;
    return minutes > 0 ? `${minutes}分${String(seconds).padStart(2, "0")}秒` : `${seconds}秒`;
};

/**
 * 显示进度对话框
 */
const showProgressDialog = ({
    title,
    message,
    canAbort = true,
    autoClose = true,
    remainTimesText = "剩余时间 {timeStr}",
}: ProgressDialogProps): ProgressDialogRet => {
    let closer: (() => void) | null = null;
    const apiRef = {
        updater: null as ((p: number, totalValue?: number) => void) | null,
        isAborted: null as (() => boolean) | null,
    };

    const ProgressDialog = () => {
        const [aborted, setAborted] = useState(false);
        const abortControllerRef = useRef(new AbortController());
        const [progressValue, setProgressValue] = useState(0);
        const [totalValue, setTotalValue] = useState(100);
        const [startTime] = useState(() => Date.now());
        const CSS_CLS = `${CSS_NS}-dialog-progress`;

        const isAborted = () => {
            return aborted || abortControllerRef.current.signal.aborted;
        };

        const updater = (p: number, newTotal?: number) => {
            if (p !== undefined) {
                setProgressValue(p);
            }
            if (newTotal !== undefined) {
                setTotalValue(newTotal);
            }
        };

        useEffect(() => {
            apiRef.updater = updater;
            apiRef.isAborted = isAborted;
        }, []);

        useEffect(() => {
            if (autoClose && progressValue >= totalValue && totalValue > 0) {
                setTimeout(() => closer?.(), 0);
            }
        }, [progressValue, totalValue]);

        const remainSecs = Math.floor(calcRemainingMSecs(progressValue, totalValue, startTime) / 1000);
        const remainSecsStr = Number.isFinite(remainSecs) ? textTranslate(remainTimesText, { timeStr: formatDuration(remainSecs) }) : "";

        return (
            <Dialog
                open={true}
                setOpen={(open) => {
                    if (!open) {
                        abortControllerRef.current.abort();
                        setAborted(true);
                        closer?.();
                    }
                }}
                showTopCloser={canAbort}
                className={CSS_CLS}
                autoFocus={false}
            >
                <Dialog.Content>
                    {!!title && <div className={`${CSS_CLS}-title`}>{title}</div>}
                    {!!message && <div className={`${CSS_CLS}-message`} dangerouslySetInnerHTML={{ __html: message }} />}
                    <progress value={progressValue} max={totalValue} className="progress" />
                    <div className={`${CSS_CLS}-status`}>
                        <span className={`${CSS_CLS}-tm`}>{remainSecsStr}</span>
                        <span className={`${CSS_CLS}-txt`}>
                            {progressValue}/{totalValue}
                            {totalValue > 0 && ` (${Math.floor((progressValue / totalValue) * 100)}%)`}
                        </span>
                    </div>
                </Dialog.Content>
            </Dialog>
        );
    };

    closer = showDialogComponent(ProgressDialog);

    return {
        updater: (p, totalValue) => apiRef.updater?.(p, totalValue),
        isAborted: () => apiRef.isAborted?.() ?? false,
        close: () => closer?.(),
    };
};

/**
 * 显示确认对话框
 * @param width 对话框宽度，默认为 DIALOG_SIZE_SMALL
 * @param className 对话框的自定义 className
 * @param confirmText 确认按钮文本，默认为 "确定"
 * @param cancelText 取消按钮文本，默认为 "取消"
 * @param onPreConfirm 确认按钮点击前的回调函数，返回 false 可阻止关闭对话框
 * @param onPreCancel 取消按钮点击前的回调函数，返回 false 可阻止关闭对话框
 * @returns Promise<void>，确认时 resolve，取消时 reject
 */
const confirm = ({
    title = null,
    message = null,
    width = DIALOG_SIZE_SMALL,
    className = "",
    confirmText = "确定",
    cancelText = "取消",
    onPreConfirm = () => true,
    onPreCancel = () => true,
}: {
    title?: string | null;
    message?: string | ReactNode | null;
    width?: string | null;
    className?: string;
    confirmText?: string;
    cancelText?: string;
    onPreConfirm?: () => boolean | void;
    onPreCancel?: () => boolean | void;
}): Promise<void> => {
    return new Promise<void>((resolve, reject) => {
        let closerFn: (() => void) | null = null;
        closerFn = showDialog({
            title,
            content: message,
            action: (
                <>
                    <button
                        data-variant="confirm"
                        onClick={() => {
                            if (onPreConfirm?.() === false) {
                                return;
                            }
                            closerFn?.();
                            resolve();
                        }}
                    >
                        {confirmText}
                    </button>
                    <button
                        data-variant="cancel"
                        onClick={() => {
                            if (onPreCancel?.() === false) {
                                return;
                            }
                            closerFn?.();
                            reject();
                        }}
                    >
                        {cancelText}
                    </button>
                </>
            ),
            className: `${CSS_NS}-dialog-confirm ${className || ""}`,
            showTopCloser: false,
            width,
        });
    });
};

/**
 * 显示提示对话框
 */
const alert = (
    title = "",
    message?: ReactNode,
    {
        closeButtonTitle = "确定",
        width = DIALOG_SIZE_SMALL,
        maxWidth = null,
    }: {
        closeButtonTitle?: string;
        width?: string;
        maxWidth?: string | null;
    } = {},
) => {
    return new Promise<void>((resolve) => {
        const closer = showDialog({
            title,
            content: message,
            action: (
                <NormalButton
                    data-variant="ok"
                    onClick={() => {
                        closer?.();
                        resolve();
                    }}
                >
                    {closeButtonTitle}
                </NormalButton>
            ),
            className: `${CSS_NS}-dialog-alert`,
            autoFocus: true,
            showTopCloser: false,
            width: width,
            maxWidth: maxWidth,
        });
    });
};

/**
 * 对话框主组件导出（含子组件及函数式调用方法）
 */
export const Dialog = Object.assign(DialogImpl, {
    Title,
    HeaderExtra,
    Content,
    Action,
    show: showDialog,
    showComponent: showDialogComponent,
    showIframe: showIframeDialog,
    showImg: showImgPreview,
    prompt,
    showProgress: showProgressDialog,
    confirm,
    alert,
});

/**
 * 把对话框当前的视觉位置落地为 left/top，并清掉用于居中的 auto 边距（供拖动前调用）
 * @param dlg - 对话框元素
 */
const materializePosition = (dlg: HTMLDialogElement): void => {
    const { left, top } = dlg.getBoundingClientRect();
    dlg.style.margin = "0";
    dlg.style.right = "auto";
    dlg.style.bottom = "auto";
    // 初始位置可能带 translate，落地为 left/top 后必须清掉，否则会偏移半个宽高
    dlg.style.transform = "none";
    dlg.style.left = `${left}px`;
    dlg.style.top = `${top}px`;
};

/**
 * 把拖动过的对话框夹回视口内（尺寸变小可能使原本合法的位置溢出）
 * 未拖动过时靠 inset:0 + margin:auto 居中，会随视口自适应，无需处理
 * @param dlg - 对话框元素
 */
const clampDialogIntoView = (dlg: HTMLDialogElement): void => {
    if (!dlg.style.left || !dlg.style.top) {
        return;
    }
    const { left, top, width, height } = dlg.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_EDGE_GAP, window.innerWidth - width - VIEWPORT_EDGE_GAP);
    const maxTop = Math.max(VIEWPORT_EDGE_GAP, window.innerHeight - height - VIEWPORT_EDGE_GAP);
    const nextLeft = Math.min(Math.max(left, VIEWPORT_EDGE_GAP), maxLeft);
    const nextTop = Math.min(Math.max(top, VIEWPORT_EDGE_GAP), maxTop);
    if (nextLeft !== left) {
        dlg.style.left = `${nextLeft}px`;
    }
    if (nextTop !== top) {
        dlg.style.top = `${nextTop}px`;
    }
};

/**
 * 是否输入类元素：这类元素里的 Esc 由控件自己消费（清空 / 取消输入 / 收起下拉），不用于关闭对话框
 * @param {Element | null} el - 当前聚焦的元素
 */
const isInputElement = (el: Element | null): boolean => !!el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || (el as HTMLElement).isContentEditable);

/**
 * 将焦点设置到容器内的第一个可聚焦元素上
 * @param {HTMLElement | null} container - 容器元素
 */
const focusFirstElement = (container: HTMLElement | null) => {
    if (!container) {
        return;
    }
    const el = findOne('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', container) as HTMLElement | null;
    if (el && typeof el.focus === "function") {
        el.focus();
    }
};

//文本类型的表单元素
const FormTextTypes = ["text", "search", "email", "tel", "url", "color", "date", "datetime-local", "time", "week", "password"];

//<input>类型表单元素
const FormInputTypes = [...FormTextTypes, "number", "range", "month", "checkbox", "radio"];

/**
 * 构建表单元素
 * @param param0
 * @returns
 */
const makeElement = ({ type, ...props }: { type: string; [key: string]: any }) => {
    if (FormInputTypes.includes(type)) {
        if (type === "number" && !props.step && props.defaultValue) {
            props.step = precisionToStep(detectedPrecision(props.defaultValue));
        }
        return <input type={type} {...props} />;
    }
    if (type === "select") {
        return <select {...props} />;
    }
    if (type === "textarea") {
        return <textarea {...props} />;
    }
    throw "type not support";
};
