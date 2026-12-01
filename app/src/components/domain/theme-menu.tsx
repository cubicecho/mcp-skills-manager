import { Button } from '@/components/ui/button';
import { Monitor, Moon, Sun } from '@/components/ui/icons';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/components/ui/menu';
import { useThemePreference } from '@/components/ui/theme-preference';
import { isThemePreference, type ThemePreference } from '@/components/ui/theme-preference-base';

/** What each theme is called and drawn with. */
const THEMES = {
  light: { label: 'Light', icon: Sun },
  dark: { label: 'Dark', icon: Moon },
  system: { label: 'System', icon: Monitor },
} as const satisfies Record<ThemePreference, { label: string; icon: typeof Sun }>;

/** The theme choice behind one button, for the phone bar, which has no room for the three side by side. */
export function ThemeMenu() {
  const [theme, setTheme] = useThemePreference();
  const { icon: Icon } = THEMES[theme];
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Theme" iconSlot={<Icon />} />
      </MenuTrigger>
      <MenuContent align="end">
        <MenuRadioGroup
          aria-label="Theme"
          value={theme}
          onValueChange={(next) => {
            if (isThemePreference(next)) {
              setTheme(next);
            }
          }}
        >
          {Object.entries(THEMES).map(([value, { label, icon: ItemIcon }]) => (
            <MenuRadioItem key={value} value={value} label={label} iconSlot={<ItemIcon />} />
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
