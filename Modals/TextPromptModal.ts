import { App, Modal } from 'obsidian';
import { applyMobileModal, suppressAutofocus } from './mobile';

/**
 * A minimal one-line text prompt, for anything that needs a single string.
 */
export class TextPromptModal extends Modal {
	private value = '';

	constructor(
		app: App,
		private title: string,
		private placeholder: string,
		private onSubmit: (value: string) => void,
		private submitLabel = 'Add'
	) {
		super(app);
	}

	onOpen() {
		this.titleEl.setText(this.title);
		const input = this.contentEl.createEl('input', {
			type: 'text',
			placeholder: this.placeholder,
			cls: 'ow-full-width',
		});
		input.addEventListener('input', (e: Event) => {
			this.value = (e.target as HTMLInputElement).value;
		});
		input.addEventListener('keydown', (e: KeyboardEvent) => {
		    if (e.isComposing || e.keyCode === 229) return; // an Enter that only confirms composed text
			if (e.key === 'Enter') {
				e.preventDefault();
				this.submit();
			}
		});

		const row = this.contentEl.createDiv({ cls: 'ow-prompt-row' });
		const ok = row.createEl('button', { text: this.submitLabel });
		ok.addEventListener('click', () => this.submit());
		const cancel = row.createEl('button', { text: 'Cancel', cls: 'ow-button-gap' });
		cancel.addEventListener('click', () => this.close());

		if (!suppressAutofocus()) window.setTimeout(() => input.focus(), 0);
		applyMobileModal(this);
	}

	private submit() {
		const v = this.value.trim();
		if (!v) return;
		this.close();
		this.onSubmit(v);
	}

	onClose() {
		this.contentEl.empty();
	}
}
