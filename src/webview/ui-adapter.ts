import type {
  ContextMenuItem,
  ContextMenuTrigger,
  GraphHostAdapter,
  UiIconName,
} from '@tag-ontology/ui/adapter';
import type { PopupMenu, PopupMenuItem } from './context-menu.ts';
import { setButtonIcon } from './icons.ts';

/** Create the thin VS Code Webview host adapter for `@tag-ontology/ui`. */
export function createVsCodeGraphAdapter(
  menu: PopupMenu,
  hooks: {
    openNote(path: string): void;
  },
): GraphHostAdapter {
  return {
    isMobile: false,
    renderIcon(target: HTMLElement, name: UiIconName): void {
      setButtonIcon(target, name);
    },
    setTooltip(target: HTMLElement, text: string): void {
      target.title = text;
      if (!target.getAttribute('aria-label')) {
        target.setAttribute('aria-label', text);
      }
    },
    showContextMenu(trigger: ContextMenuTrigger, items: readonly ContextMenuItem[]): void {
      const mapped: PopupMenuItem[] = [];
      for (const entry of items) {
        if (entry.separatorBefore) mapped.push({ separator: true });
        mapped.push({
          label: entry.label,
          ...(entry.icon !== undefined && { icon: entry.icon }),
          action: () => {
            void entry.action();
          },
        });
      }
      menu.open(trigger.clientX, trigger.clientY, mapped, trigger.anchor);
    },
    openNote(path: string): void {
      hooks.openNote(path);
    },
  };
}
