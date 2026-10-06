"use client";

import { Button, InputGroup, Label, Modal, TextField } from "@heroui/react";
import { cloneElement, type ReactElement, useEffect, useState } from "react";
import { ACCESS_KEY_STORAGE, ReadAccessKey } from "./api";
import { AmbientSwitch } from "./Ambient";
import { ThemeSwitcher } from "./ThemeSwitcher";

interface TriggerProps {
    onPress?: () => void;
}

export default function Settings({ trigger }: { trigger: ReactElement<TriggerProps> }) {
    const [isOpen, setIsOpen] = useState(false);
    const [accessKey, setAccessKey] = useState("");
    const [isRevealed, setIsRevealed] = useState(false);
    const [savedAt, setSavedAt] = useState<number | null>(null);

    // Načíst až po otevření - localStorage na serveru neexistuje a hodnota
    // se mohla mezitím změnit v jiné kartě.
    useEffect(() => {
        if (isOpen) {
            setAccessKey(ReadAccessKey());
            setIsRevealed(false);
            setSavedAt(null);
        }
    }, [isOpen]);

    function Save() {
        const value = accessKey.trim();
        if (value) window.localStorage.setItem(ACCESS_KEY_STORAGE, value);
        else window.localStorage.removeItem(ACCESS_KEY_STORAGE);
        setSavedAt(Date.now());
    }

    // HeroUI Modal si drží vlastní stav pro trigger uvnitř sebe; když ho řídíme
    // zvenku, musí trigger zůstat MIMO <Modal> a přepínat náš vlastní isOpen.
    const Open = () => setIsOpen(true);
    const boundTrigger = cloneElement(trigger, { onPress: Open });

    return (
        <>
            {boundTrigger}
            <Modal>
                <Modal.Backdrop isOpen={isOpen} onOpenChange={setIsOpen}>
                    <Modal.Container>
                        <Modal.Dialog>
                            <Modal.CloseTrigger />
                            <Modal.Header>
                                <Modal.Heading>settings</Modal.Heading>
                            </Modal.Header>
                            <Modal.Body>
                                <div className="flex flex-col gap-4">
                                    <TextField name="accessKey" className="w-full">
                                        <Label className="text-xs text-muted">access key</Label>
                                        <InputGroup>
                                            <InputGroup.Input
                                                autoFocus
                                                type={isRevealed ? "text" : "password"}
                                                autoComplete="off"
                                                placeholder="paste your invite code…"
                                                value={accessKey}
                                                onChange={(e) => { setAccessKey(e.currentTarget.value); setSavedAt(null); }}
                                                // není to formulář, takže Enter musí uložit ručně
                                                onKeyDown={(e) => { if (e.key === "Enter") Save(); }}
                                            />
                                            <InputGroup.Suffix className="pr-1">
                                                <Button size="sm" variant="tertiary" onPress={() => setIsRevealed(v => !v)}>
                                                    {isRevealed ? "hide" : "show"}
                                                </Button>
                                            </InputGroup.Suffix>
                                        </InputGroup>
                                    </TextField>

                                    <p className="text-xs text-muted">
                                        Required for HeroHero. It's stored only in this browser and sent
                                        only to the aura API.
                                    </p>

                                    {savedAt && (
                                        <p className="text-xs text-success">
                                            {accessKey.trim() ? "saved" : "key removed"}
                                        </p>
                                    )}

                                    <div className="flex flex-col gap-1">
                                        <p className="text-xs text-muted">theme</p>
                                        <ThemeSwitcher />
                                    </div>

                                    <div className="flex flex-col gap-1">
                                        <p className="text-xs text-muted">ambient mode (glow around videos and covers)</p>
                                        <AmbientSwitch />
                                    </div>
                                </div>
                            </Modal.Body>
                            <Modal.Footer>
                                <Button variant="tertiary" onPress={() => setIsOpen(false)}>close</Button>
                                <Button onPress={Save}>save</Button>
                            </Modal.Footer>
                        </Modal.Dialog>
                    </Modal.Container>
                </Modal.Backdrop>
            </Modal>
        </>
    );
}
