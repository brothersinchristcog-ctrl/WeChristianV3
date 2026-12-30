import React, { createContext, useContext, useState, useEffect } from 'react';
import { useColorScheme, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useChurch } from './ChurchContext';

type ThemeMode = 'light' | 'dark';
export type FontStyleOption = 'modern' | 'classic' | 'prominent';

export const FONT_STYLE_OPTIONS: { id: FontStyleOption; label: string; desc: string; family: string; preview: string }[] = [
  { id: 'modern', label: 'Modern', desc: 'Clean · System default', family: Platform.OS === 'ios' ? 'System' : 'sans-serif', preview: 'sans-serif' },
  { id: 'classic', label: 'Classic', desc: 'Elegant · Serif style', family: Platform.OS === 'ios' ? 'Georgia' : 'serif', preview: 'serif' },
  { id: 'prominent', label: 'Prominent', desc: 'Bold · Crisp & clear', family: Platform.OS === 'ios' ? 'Avenir-Medium' : 'sans-serif-medium', preview: Platform.OS === 'ios' ? 'Avenir-Medium' : 'sans-serif-medium' },
];

interface ThemeContextType {
  mode: ThemeMode;
  isDark: boolean;
  toggleTheme: () => void;
  colors: any;
  fontStyle: FontStyleOption;
  scaleFont: (size: number) => number;
  currentThemeOption: {
    barStyle: 'light-content' | 'dark-content';
    isDark: boolean;
    bg: string;
    surface: string;
    text: string;
    textSecondary: string;
    border: string;
    accent: string;
    headerGradient: readonly [string, string];
  };
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { activeChurch } = useChurch();
  const systemScheme = useColorScheme();
  const [mode, setMode] = useState<ThemeMode>('dark'); // Default to dark for the premium look

  useEffect(() => {
    loadTheme();
  }, []);

  const loadTheme = async () => {
    const saved = await AsyncStorage.getItem('user_theme');
    if (saved) setMode(saved as ThemeMode);
  };

  const toggleTheme = async () => {
    const newMode = mode === 'light' ? 'dark' : 'light';
    setMode(newMode);
    await AsyncStorage.setItem('user_theme', newMode);
  };

  const isDark = mode === 'dark';

  // Base Defaults (WeChristian theme)
  let primary = '#1a2d5a';
  let accent = '#c0392b';
  let backgroundColor = isDark ? '#0f172a' : '#f0f2f7';
  let textColor = isDark ? '#f8fafc' : '#111827';

  // Override with Church Theme if available
  if (activeChurch?.theme) {
    primary = activeChurch.theme.primaryColor || primary;
    accent = activeChurch.theme.secondaryColor || accent;
    if (activeChurch.theme.backgroundColor) {
      backgroundColor = activeChurch.theme.backgroundColor;
    }
    if (activeChurch.theme.textColor) {
      textColor = activeChurch.theme.textColor;
    }
  }

  const colors = {
    primary,
    accent,
    gold: '#fbbf24',
    
    // Dynamic Colors
    bg: backgroundColor,
    background: backgroundColor,
    surface: isDark ? '#1e293b' : '#ffffff',
    text: textColor,
    textSecondary: isDark ? '#94a3b8' : '#64748b',
    border: isDark ? '#334155' : '#e2e8f0',
    header: primary,
    card: isDark ? '#1e293b' : '#ffffff',
  };

  const scaleFont = (size: number) => size;
  const currentThemeOption = {
    barStyle: (isDark ? 'light-content' : 'dark-content') as 'light-content' | 'dark-content',
    isDark,
    bg: colors.background,
    surface: colors.surface,
    text: colors.text,
    textSecondary: colors.textSecondary,
    border: colors.border,
    accent: colors.accent,
    headerGradient: [colors.primary, colors.accent] as const,
  };

  return (
    <ThemeContext.Provider
      value={{
        mode,
        isDark,
        toggleTheme,
        colors,
        fontStyle: 'modern',
        scaleFont,
        currentThemeOption,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
};
