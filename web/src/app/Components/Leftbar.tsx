"use client"
import { Button, Chip, Drawer, Popover } from "@heroui/react";
import { type ReactNode, useState } from "react"
import Settings from "./Settings";

/** Co umí API (ValidateURL + extraktory). Při přidání nové služby doplnit i sem. */
const SUPPORTED_SITES = ["soundcloud", "herohero", "youtube", "youtube music"];

export type Tab = "download" | "remux";

interface NavProps {
    selectedTab: Tab;
    onSelect: (tab: Tab) => void;
}

interface NavItemProps {
    icon: ReactNode;
    label: string;
    isActive?: boolean;
    onPress?: () => void;
}

/** Položka navigace - Button kvůli klávesnici a čtečkám, vzhled zůstává „pilulka". */
function NavItem({ icon, label, isActive = false, onPress }: NavItemProps) {
    return (
        <Button
            variant="ghost"
            fullWidth
            aria-current={isActive ? "page" : undefined}
            onPress={onPress}
            className={`justify-start gap-2 rounded-full px-2 text-accent [&_svg]:size-6 ${isActive ? "bg-background-tertiary" : ""}`}
        >
            {icon}
            {label}
        </Button>
    );
}

function Logo() {
    // span, ne h1: v draweru stojí uvnitř Drawer.Heading (h2) a stránka má svůj nadpis
    return <span className="font-semibold tracking-tighter text-accent text-2xl">aura</span>;
}

/** Obsah navigace - stejný v desktopovém sidebaru i v mobilním draweru. */
function NavContent({ selectedTab, onSelect }: NavProps) {
    return (
        <nav aria-label="Main navigation" className="flex flex-col justify-between flex-1 my-4 w-full">
            <div className="flex flex-col items-start w-full gap-0.5">
                <NavItem
                    label="download"
                    isActive={selectedTab === "download"}
                    onPress={() => onSelect("download")}
                    icon={<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent"><path d="M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z" /></svg>}
                />
                <NavItem
                    label="remux"
                    isActive={selectedTab === "remux"}
                    onPress={() => onSelect("remux")}
                    icon={<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent"><path d="M482-160q-134 0-228-93t-94-227v-7l-64 64-56-56 160-160 160 160-56 56-64-64v7q0 100 70.5 170T482-240q26 0 51-6t49-18l60 60q-38 22-78 33t-82 11Zm278-161L600-481l56-56 64 64v-7q0-100-70.5-170T478-720q-26 0-51 6t-49 18l-60-60q38-22 78-33t82-11q134 0 228 93t94 227v7l64-64 56 56-160 160Z" /></svg>}
                />
            </div>

            {/* Dolní položky */}
            <div className="flex flex-col items-start w-full gap-0.5">
                <Settings trigger={
                    <NavItem
                        label="settings"
                        icon={<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent"><path d="m370-80-16-128q-13-5-24.5-12T307-235l-119 50L78-375l103-78q-1-7-1-13.5v-27q0-6.5 1-13.5L78-585l110-190 119 50q11-8 23-15t24-12l16-128h220l16 128q13 5 24.5 12t22.5 15l119-50 110 190-103 78q1 7 1 13.5v27q0 6.5-2 13.5l103 78-110 190-118-50q-11 8-23 15t-24 12L590-80H370Zm70-80h79l14-106q31-8 57.5-23.5T639-327l99 41 39-68-86-65q5-14 7-29.5t2-31.5q0-16-2-31.5t-7-29.5l86-65-39-68-99 42q-22-23-48.5-38.5T533-694l-13-106h-79l-14 106q-31 8-57.5 23.5T321-633l-99-41-39 68 86 64q-5 15-7 30t-2 32q0 16 2 31t7 30l-86 65 39 68 99-42q22 23 48.5 38.5T427-266l13 106Zm42-180q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342-480q0 58 40.5 99t99.5 41Zm-2-140Z" /></svg>}
                    />
                } />
                <Popover>
                    <Popover.Trigger>
                        <NavItem
                            label="supported sites"
                            icon={<svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent"><path d="M720-120H280v-520l280-280 50 50q7 7 11.5 19t4.5 23v14l-44 174h258q32 0 56 24t24 56v80q0 7-2 15t-4 15L794-168q-9 20-30 34t-44 14Zm-360-80h360l120-280v-80H480l54-220-174 174v406Zm0-406v406-406Zm-80-34v80H160v360h120v80H80v-520h200Z" /></svg>}
                        />
                    </Popover.Trigger>
                    <Popover.Content placement="top start">
                        <Popover.Dialog className="flex max-w-64 flex-col gap-2">
                            <Popover.Heading className="text-xs text-muted">supported sites</Popover.Heading>
                            <div className="flex flex-wrap gap-1.5">
                                {SUPPORTED_SITES.map(site => (
                                    <Chip key={site} color="accent" variant="soft" className="rounded-md">{site}</Chip>
                                ))}
                            </div>
                        </Popover.Dialog>
                    </Popover.Content>
                </Popover>
            </div>
        </nav>
    );
}

/**
 * Desktop (md+): pevný sidebar vlevo.
 * Mobil: horní lišta s tlačítkem, navigace vyjede zleva jako Drawer.
 */
export default function Leftbar({ selectedTab, onSelect }: NavProps) {
    const [isDrawerOpen, setIsDrawerOpen] = useState(false);

    // Výběr záložky na mobilu rovnou zavře drawer, ať je vidět obsah
    function Select(tab: Tab) {
        onSelect(tab);
        setIsDrawerOpen(false);
    }

    return (
        <>
            <aside className="fixed left-0 top-0 hidden h-dvh w-[250px] flex-col justify-between rounded-r-4xl bg-surface-tertiary p-4 md:flex">
                <div className="flex h-10 shrink-0 flex-row items-center"><Logo /></div>
                <NavContent selectedTab={selectedTab} onSelect={onSelect} />
            </aside>

            <header className="fixed inset-x-0 top-0 z-30 flex h-14 flex-row items-center justify-between rounded-b-3xl bg-surface-tertiary px-4 md:hidden">
                <Logo />
                <Button isIconOnly variant="tertiary" aria-label="Open menu" onPress={() => setIsDrawerOpen(true)}>
                    <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" aria-hidden="true" className="fill-accent"><path d="M120-240v-80h720v80H120Zm0-200v-80h720v80H120Zm0-200v-80h720v80H120Z" /></svg>
                </Button>
            </header>

            <Drawer>
                <Drawer.Backdrop isOpen={isDrawerOpen} onOpenChange={setIsDrawerOpen} variant="blur">
                    <Drawer.Content placement="left">
                    <Drawer.Dialog className="flex w-[260px] flex-col rounded-r-4xl bg-surface-tertiary p-4">
                        <Drawer.CloseTrigger aria-label="Close menu" />
                        <Drawer.Header className="h-10 justify-center p-0">
                            <Drawer.Heading><Logo /></Drawer.Heading>
                        </Drawer.Header>
                        <Drawer.Body className="flex flex-1 p-0">
                            <NavContent selectedTab={selectedTab} onSelect={Select} />
                        </Drawer.Body>
                    </Drawer.Dialog>
                    </Drawer.Content>
                </Drawer.Backdrop>
            </Drawer>
        </>
    )
}
