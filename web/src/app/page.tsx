"use client"
import { useState } from "react";
import CenterDownload from "./Components/CenterDownload";
import Leftbar, { type Tab } from "./Components/Leftbar";
import Queue from "./Components/Queue";
import RemuxDrop from "./Components/RemuxDrop";

export default function Home() {
  const [tab, setTab] = useState<Tab>("download");

  return (
    <>
      <Leftbar selectedTab={tab} onSelect={setTab} />
      {/* mobil: pod horní lištou (h-14), desktop: vedle sidebaru */}
      <div className="absolute left-0 right-0 top-14 bottom-0 md:left-[250px] md:top-0">
        <div className="flex gap-3 flex-col items-center absolute left-1/2 top-1/2 translate-[-50%] w-full max-w-[600px] px-4">
          {tab === "download" ? <CenterDownload /> : <RemuxDrop />}
        </div>
      </div>
      <Queue/>
    </>
  );
}
