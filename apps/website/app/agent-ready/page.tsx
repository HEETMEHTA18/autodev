import type { Metadata } from "next";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import AgentReady from "./AgentReady";

export const metadata: Metadata = {
  title: "AgentReady | AutoDevs",
  description: "Audit how AI agents discover and read your website, review evidence, and export agent-readable content.",
  alternates: { canonical: "https://autodevs.dev/agent-ready" },
};

export default function AgentReadyPage() {
  return (
    <>
      <Navbar />
      <AgentReady />
      <Footer />
    </>
  );
}
