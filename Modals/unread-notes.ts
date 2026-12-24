/**
 * The notes Validate could not read, said in its dialogs: "No issues" beside a note that Upload and
 * Copy will leave out reads as all clear, and the notice naming it is gone in seconds.
 */
export function unreadNotesLine(unread: readonly string[]): string {
	if (unread.length === 0) return '';
	const one = unread.length === 1;
	const more = unread.length > 5 ? ` and ${unread.length - 5} more` : '';
	return `${unread.length} note${one ? '' : 's'} could not be read, so Upload and Copy leave ${one ? 'it' : 'them'} out: ${unread.slice(0, 5).join(', ')}${more}. Fix the lines between the two --- in the note${one ? '' : 's'}, with nothing above the first one.`;
}
