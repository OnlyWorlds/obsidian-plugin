import { App, DropdownComponent, Modal, normalizePath, Notice, TFile, TFolder } from 'obsidian';
import { applyMobileModal, suppressAutofocus } from './mobile';
import { READ_ONLY_WORLDS_NOT_LISTED } from '../vault/world-key';

export class WorldPinSelectionModal extends Modal {
    onChoose: (pin: number, worldFolder: string) => void;
    activeWorldName: string;
    /** The worlds to offer; when unset, every world folder in the vault. */
    worlds?: string[];
    /** True when read-only worlds were left out of `worlds`: the dialog says so. */
    readOnlyLeftOut = false;

    constructor(app: App, onChoose: (pin: number, worldFolder: string) => void, activeWorldName: string) {
        super(app);
        this.onChoose = onChoose;
        this.activeWorldName = activeWorldName;
    }

    async onOpen() {
        let { contentEl } = this;
        contentEl.createEl('h3', { text: 'Select world and enter PIN' });
        contentEl.addClass('pin-selection-modal');

        // Add description text
        const description = contentEl.createEl('p');
        description.setText(`Select the world to export, then enter your OnlyWorlds PIN to verify permission.`);
        description.addClass('ow-dialog-desc');

        // World Selection Section
        contentEl.createEl('label', { text: 'World', cls: 'ow-field-label' });
        
        const worldFolders = this.worlds ?? await this.getWorldFolders();
        const dropdown = new DropdownComponent(contentEl);
        dropdown.selectEl.addClass('pin-selection-dropdown');
        dropdown.selectEl.addClass('ow-field-input');

        worldFolders.forEach(folder => {
            dropdown.addOption(folder, folder);
        });
        if (worldFolders.length > 0) {
            dropdown.setValue(this.activeWorldName || worldFolders[0]);
        }
        if (this.readOnlyLeftOut) {
            contentEl.createEl('p', { text: READ_ONLY_WORLDS_NOT_LISTED, cls: 'setting-item-description' });
        }

        // PIN Input Section
        contentEl.createEl('label', { text: 'PIN', cls: 'ow-field-label' });
        
        const input = contentEl.createEl('input', {
            type: 'password',
            placeholder: '',
            cls: 'pin-selection-input ow-field-input ow-field-last'
        });
        
        // Add min/max attributes for 4-digit validation
        input.setAttribute('min', '1000');
        input.setAttribute('max', '9999');
        input.setAttribute('maxlength', '4');
        
        // Prevent entering more than 4 digits
        input.addEventListener('input', (e: Event) => {
            const target = e.target as HTMLInputElement;
            if (target.value.length > 4) {
                target.value = target.value.slice(0, 4);
            }
        });

        // Button Container
        const buttonContainer = contentEl.createDiv({ cls: 'ow-button-row' });
        
        // Cancel Button
        const cancelButton = buttonContainer.createEl('button', { text: 'Cancel' });
        cancelButton.addEventListener('click', () => {
            this.close();
        });
        
        // Export Button
        const exportButton = buttonContainer.createEl('button', { text: 'Validate', cls: 'ow-button-gap' });
        exportButton.addEventListener('click', () => {
            this.validateAndSubmit(input.value, dropdown.getValue());
        });

        // Handle Enter key
        input.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.isComposing || e.keyCode === 229) return; // an Enter that only confirms composed text
            if (e.key === 'Enter') {
                e.preventDefault();
                this.validateAndSubmit(input.value, dropdown.getValue());
            }
        });

        if (!suppressAutofocus()) input.focus();
        applyMobileModal(this);
    }

    validateAndSubmit(pinValue: string, worldFolder: string) {
        const pin = parseInt(pinValue, 10);
        if (isNaN(pin) || pin < 1000 || pin > 9999) {
            new Notice('Enter a 4-digit PIN (1000 to 9999)');
            return;
        }
        this.close();
        this.onChoose(pin, worldFolder);
    }

    async getWorldFolders(): Promise<string[]> { 
        const worldsPath = normalizePath('OnlyWorlds/Worlds/');
        const worldsFolder = this.app.vault.getAbstractFileByPath(worldsPath);

        if (!(worldsFolder instanceof TFolder)) {
            console.error('Expected worlds folder not found.');
            return [];  
        }

        return worldsFolder.children
            .filter(child => child instanceof TFolder && child.children.some(file => file instanceof TFile && file.name === "World.md"))
            .map(folder => folder.name);
    }

    onClose() {
        let { contentEl } = this;
        contentEl.empty();
    }
} 