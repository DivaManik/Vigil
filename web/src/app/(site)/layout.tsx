import type { Metadata, Viewport } from "next";
import "./site.css";
import { Footer, Header, Manners, Page, Sky, Strip } from "@/components/frame.tsx";
import { OwnWallet } from "@/components/own-wallet.tsx";
import { Arrive } from "@/components/arrive.tsx";
import { VigilProvider } from "@/lib/vigil/context.tsx";
import { WalletProvider } from "@/lib/wallet.tsx";

export const metadata: Metadata = {
  title: { default: "Vigil", template: "%s · Vigil" },
  description: "A test project: borrow test dollars against test Tesla shares, keep the amounts private, and let a robot watch the loan.",
};
export const viewport: Viewport = { themeColor: "#f3cfc4" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <VigilProvider>
            <OwnWallet />
            <Arrive />
            <Sky />
            <Manners />
            <Strip />
            <Header />
            <main id="main">
              <Page>{children}</Page>
            </main>
            <Footer />
          </VigilProvider>
        </WalletProvider>
      </body>
    </html>
  );
}
