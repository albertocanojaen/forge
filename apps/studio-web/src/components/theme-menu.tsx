import { DropdownMenu } from "radix-ui";
import { chooseTheme, THEMES, useTheme } from "../theme.js";
import { IconButton } from "./button.js";
import { Icon } from "./icon.js";
import { layers } from "./layers.js";

export function ThemeMenu() {
  const now = useTheme();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <IconButton icon="theme" label="Switch theme" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={layers()}>
        <DropdownMenu.Content
          side="top"
          align="end"
          sideOffset={4}
          className="z-10 border border-edge bg-bg py-1"
        >
          <DropdownMenu.RadioGroup value={now}>
            {THEMES.map(([name, text]) => (
              <DropdownMenu.RadioItem
                key={name}
                value={name}
                onSelect={() => chooseTheme(name)}
                className="flex h-9 cursor-pointer items-center gap-2 pr-4 pl-9 outline-none data-highlighted:bg-soft data-[state=checked]:pl-3"
              >
                <DropdownMenu.ItemIndicator>
                  <Icon name="check" size={16} />
                </DropdownMenu.ItemIndicator>
                {text}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
