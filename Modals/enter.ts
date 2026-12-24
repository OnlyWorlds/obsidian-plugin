import { Platform } from 'obsidian';

/**
 * True for an Enter that means "go". The Enter that accepts an input method's candidate (Japanese,
 * Chinese, Korean and others) arrives while composing (or as keyCode 229) and belongs to the input method.
 * The Android app is left as it was: its soft keyboards compose ordinary words, and no phone has walked this.
 */
export function submitsOnEnter(e: KeyboardEvent): boolean {
	if (e.key !== 'Enter') return false;
	return Platform?.isAndroidApp === true || (!e.isComposing && e.keyCode !== 229);
}
