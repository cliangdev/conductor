import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
// Creative editor/library boards render this everywhere they mount — imported once, globally, so
// no route pays for it twice. Every class is `cc-`-prefixed, so it cannot collide with app Tailwind.
import '@cliangdev/creative-render/styles.css'
import { AuthProvider } from '@/contexts/AuthContext'
import { ToastProvider } from '@/components/ui/toast'
import { ThemeProvider } from '@/components/providers/ThemeProvider'
import { resolveSiteUrl } from '@/lib/site-url'

const inter = Inter({ subsets: ['latin'], variable: '--font-sans' })

const siteUrl = resolveSiteUrl()
const description =
  'One workspace for a team of AI agents. They write the specs, ship the code, make and publish the marketing and keep the wiki current. Your team approves what goes out.'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'Conductor',
    template: '%s · Conductor',
  },
  description,
  openGraph: {
    type: 'website',
    siteName: 'Conductor',
    title: 'Conductor',
    description,
    url: '/',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Conductor',
    description,
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <ThemeProvider>
          <AuthProvider>
            <ToastProvider>{children}</ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
