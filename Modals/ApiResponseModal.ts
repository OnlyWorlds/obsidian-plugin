import { App, Modal } from 'obsidian';
import { applyMobileModal } from './mobile';

export class ApiResponseModal extends Modal {
    success: boolean;
    message: string;
    details: Record<string, any> | null;
    onCloseCallback: () => void;
    customTitle: string | null;
    showDetails: boolean;

    constructor(
        app: App, 
        success: boolean, 
        message: string, 
        details: Record<string, any> | null = null, 
        onCloseCallback: () => void = () => {},
        customTitle: string | null = null,
        showDetails: boolean = true
    ) {
        super(app);
        this.success = success;
        this.message = message;
        this.details = details;
        this.onCloseCallback = onCloseCallback;
        this.customTitle = customTitle;
        this.showDetails = showDetails;
    }

    onOpen() {
        let { contentEl } = this;
        
        // Create header
        const icon = this.success ? '✅' : '❌';
        // Use custom title if provided, otherwise use default
        const title = this.success ? 'Success' : (this.customTitle || 'Error');
        
        const header = contentEl.createDiv({ cls: 'ow-response-header' });
        
        header.createSpan({ text: icon, cls: 'ow-response-icon' });
        
        header.createEl('h3', { text: title });
        
        // Create message
        contentEl.createEl('p', { text: this.message, cls: 'ow-response-message' });
        
        // Create details section if available and showDetails is true
        if (this.success && this.details && this.showDetails) {
            const detailsContainer = contentEl.createDiv({ cls: 'ow-response-details' });
            
            if (this.details.api_key) {
                const apiKeyRow = detailsContainer.createDiv();
                apiKeyRow.createEl('strong', { text: 'API key: ' });
                apiKeyRow.createSpan({ text: this.details.api_key });
                
                // Add a note about the API key
                const note = contentEl.createEl('p', { cls: 'ow-response-note' });
                note.textContent = 'This API key is required to access your world. Save it somewhere safe.';
            }
        } else if (this.success && this.details && !this.showDetails && this.details.api_key) {
            // If details are hidden for a success message, don't show any additional notes
        }
        
        // Create close button
        const buttonContainer = contentEl.createDiv({ cls: 'ow-button-row-center' });
        
        const closeButton = buttonContainer.createEl('button', { text: 'Close' });
        closeButton.addEventListener('click', () => {
            this.close();
        });
        applyMobileModal(this);
    }

    onClose() {
        let { contentEl } = this;
        contentEl.empty();
        this.onCloseCallback();
    }
} 