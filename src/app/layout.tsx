import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import './wall.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'Board AI',
  description: "Tableau d'affichage local piloté par MCP",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
