import type { Metadata } from 'next';
import { JetBrains_Mono, Roboto_Condensed } from 'next/font/google';
import { LangProvider } from '@/components/LangProvider';
import { currentRole } from '@/lib/auth/current-role';
import { getLang, getT } from '@/lib/i18n/server';
import { MODE_SCRIPT } from '@/lib/mode';
import './globals.css';

const robotoCondensed = Roboto_Condensed({
  subsets: ['latin'],
  variable: '--font-roboto-condensed',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'Rust Legacy Ops', description: (await getT()).meta.description };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getLang();
  return (
    <html lang={lang} className={`${robotoCondensed.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        {/* Sets data-theme before first paint (no flash of the wrong mode). */}
        <script dangerouslySetInnerHTML={{ __html: MODE_SCRIPT }} />
      </head>
      {/* data-role=viewer hides every [data-admin] control (globals.css); the proxy refuses those writes anyway */}
      <body data-role={await currentRole()}>
        <LangProvider lang={lang}>{children}</LangProvider>
      </body>
    </html>
  );
}
