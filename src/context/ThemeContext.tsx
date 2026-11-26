import { createContext, useContext, useEffect, useState, ReactNode } from 'react'

type Theme = 'light' | 'dark'

interface ThemeContextType {
  theme: Theme
  isDark: boolean
  toggleTheme: () => void
  setTheme: (theme: Theme) => void
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('recoverbox_theme') as Theme | null
      if (saved === 'dark' || saved === 'light') return saved
    } catch (e) {}
    return 'light' // Default to light theme for a clean, predictable experience
  })

  useEffect(() => {
    const root = document.documentElement
    const body = document.body
    if (theme === 'dark') {
      root.classList.add('dark')
      body?.classList.add('dark')
    } else {
      root.classList.remove('dark')
      body?.classList.remove('dark')
    }
    try {
      localStorage.setItem('recoverbox_theme', theme)
    } catch (e) {}
  }, [theme])

  const toggleTheme = () => {
    setThemeState((prev) => (prev === 'light' ? 'dark' : 'light'))
  }

  const setTheme = (t: Theme) => {
    setThemeState(t)
    // Synchronously update class list immediately to eliminate any lag
    if (t === 'dark') {
      document.documentElement.classList.add('dark')
      document.body?.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
      document.body?.classList.remove('dark')
    }
    try {
      localStorage.setItem('recoverbox_theme', t)
    } catch (e) {}
  }

  return (
    <ThemeContext.Provider value={{ theme, isDark: theme === 'dark', toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider')
  }
  return context
}
