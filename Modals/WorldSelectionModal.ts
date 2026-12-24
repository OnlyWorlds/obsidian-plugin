import { App, DropdownComponent, Modal, normalizePath, TFile, TFolder } from 'obsidian';
import { applyMobileModal, suppressAutofocus } from './mobile';
import { submitsOnEnter } from './enter';

export class WorldSelectionModal extends Modal {
    onChoose: (worldFolder: string) => void;
    activeWorldName: string;

    constructor(app: App, onChoose: (worldFolder: string) => void, activeWorldName: string) {
        super(app);
        this.onChoose = onChoose;
        this.activeWorldName = activeWorldName;
    }

    async onOpen() {
        let { contentEl } = this;
        contentEl.createEl('h3', { text: 'Select world' });
        contentEl.addClass('world-selection-modal');

        // Add description text
        const description = contentEl.createEl('p');
        description.setText(`Select the world to copy.`);
        description.addClass('ow-dialog-desc');

        // World Selection Section
        contentEl.createEl('label', { text: 'World', cls: 'ow-field-label' });
        
        const worldFolders = await this.getWorldFolders();
        const dropdown = new DropdownComponent(contentEl);
        dropdown.selectEl.addClass('world-selection-dropdown');
        dropdown.selectEl.addClass('ow-field-input');

        worldFolders.forEach(folder => {
            dropdown.addOption(folder, folder);
        });
        if (worldFolders.length > 0) {
            dropdown.setValue(this.activeWorldName || worldFolders[0]);
        }

        // Button Container
        const buttonContainer = contentEl.createDiv({ cls: 'ow-button-row' });
        
        // Cancel Button
        const cancelButton = buttonContainer.createEl('button', { text: 'Cancel' });
        cancelButton.addEventListener('click', () => {
            this.close();
        });
        
        // Validate Button
        const validateButton = buttonContainer.createEl('button', { text: 'Validate', cls: 'ow-button-gap' });
        validateButton.addEventListener('click', () => {
            this.close();
            this.onChoose(dropdown.getValue());
        });

        // Handle Enter key
        dropdown.selectEl.addEventListener('keydown', (e: KeyboardEvent) => {
            if (submitsOnEnter(e)) {
                e.preventDefault();
                this.close();
                this.onChoose(dropdown.getValue());
            }
        });

        if (!suppressAutofocus()) dropdown.selectEl.focus();
        applyMobileModal(this);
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