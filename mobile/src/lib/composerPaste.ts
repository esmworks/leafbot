import { requireOptionalNativeModule, NativeModule } from 'expo';
import { useEffect, useRef } from 'react';

/** The `nativeID` that marks the text box the native side lets take pasted pictures. */
export const COMPOSER_PASTE_ID = 'chat-composer';

/** A picture pasted into the composer, written to a file on the phone. */
export interface PastedImage {
  uri: string;
  mimeType: string;
  size: number;
}

type Events = { onPasteImages: (e: { files: PastedImage[] }) => void };
declare class ComposerPasteModule extends NativeModule<Events> {}

/**
 * The module that lets the composer take pasted pictures (iOS only). Builds made before it was
 * added have none; code updates reach those too, so pasting pictures just stays unavailable there.
 */
const pasteModule = requireOptionalNativeModule<ComposerPasteModule>('ComposerPaste');

/**
 * Hands `onPaste` the pictures pasted into a composer. Every mounted composer hears a paste, so
 * `onPaste` takes it only when its own box is the one being typed in.
 */
export function usePastedImages(onPaste: (files: PastedImage[]) => void) {
  const latest = useRef(onPaste);
  useEffect(() => {
    latest.current = onPaste;
  });
  useEffect(() => {
    if (!pasteModule) return;
    const sub = pasteModule.addListener('onPasteImages', (e) => latest.current(e.files));
    return () => sub.remove();
  }, []);
}
