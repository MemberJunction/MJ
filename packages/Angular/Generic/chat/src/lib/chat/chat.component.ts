import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, Output, ViewChild } from '@angular/core';
import { MarkdownService } from '@memberjunction/ng-markdown';
import { LogError } from '@memberjunction/core'


export class ChatWelcomeQuestion {
  public topLine: string="";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  public bottomLine: string="";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  public prompt: string="";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}
export class ChatMessage {
  public message!: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  public senderName!: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  public senderType: 'user' | 'ai' = 'user';  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  public id?: string | number | null;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  /** Optional: indicates a tool execution is in progress */
  public toolName?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  /** Optional: indicates a thinking/processing state */
  public isThinking?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  /** Timestamp when the message was created */
  public timestamp: Date = new Date();  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

  constructor(message: string, senderName: string, senderType: 'user' | 'ai', id: string | number | null = null) {
    this.message = message;
    this.senderName = senderName;
    this.senderType = senderType;
    this.id = id;
    this.timestamp = new Date();
  }
}

@Component({
  standalone: false,
  selector: 'mj-chat',
  templateUrl: './chat.component.html',
  styleUrl: './chat.component.css'
})
export class ChatComponent implements AfterViewInit {
  @Input() InitialMessage: string = '';
  @Input() Messages: ChatMessage[] = [];
  /**
   * Optional, provide this to show an image for the AI. If not provided, a default robot icon will be shown.
   */
  @Input() AIImageURL: string = '';
  @Input() AILargeImageURL: string = '';

  /**
   * Optional, provide up to 4 welcome questions with example prompts. 
   * These will be shown to the user when the chat is first opened and there are no messages.
   */
  @Input() WelcomeQuestions: ChatWelcomeQuestion[] = [];

  /**
   * Optional, provide a prompt for the user when they click the clear all messages button.
   */
  @Input() ClearAllMessagesPrompt: string = 'Are you sure you want to clear all messages?';

  /**
   * Set this to enable/disable sending of a message. Whenever the input is empty, this field will be
   * ignored and the send button will be disabled.
   */
  @Input() AllowSend: boolean = true;
  public InternalAllowSend: boolean = true;
  /**
   * The placeholder text for the input field
   */
  @Input() public Placeholder: string = 'Type a message...';

  private _showWaitingIndicator: boolean = false;
  @Input() public get ShowWaitingIndicator(): boolean {
    return this._showWaitingIndicator;
  }
  public set ShowWaitingIndicator(value: boolean) {
    this._showWaitingIndicator = value;
    this.cd?.detectChanges(); // Manually trigger change detection
    if (!value)  {
      this.FocusTextArea();
    }
  }

  ngAfterViewInit(): void {
    this.FocusTextArea();
  }

  @Output() MessageAdded = new EventEmitter<ChatMessage>();
  @Output() ClearChatRequested = new EventEmitter<void>();

  @ViewChild('messagesContainer', { static: true }) private messagesContainer!: ElementRef;
  @ViewChild('theInput') TheInput: ElementRef | undefined;

  /** @deprecated Use {@link TheInput}. */
  get theInput(): ElementRef | undefined {
    return this.TheInput;
  }
  /** @deprecated Use {@link TheInput}. */
  set theInput(value: ElementRef | undefined) {
    this.TheInput = value;
  }

  public CurrentMessage: string = '';

  /** @deprecated Use {@link CurrentMessage}. */
  public get currentMessage(): string {
    return this.CurrentMessage;
  }
  /** @deprecated Use {@link CurrentMessage}. */
  public set currentMessage(value: string) {
    this.CurrentMessage = value;
  }
  public ShowingClearAllDialog: boolean = false;

  /** @deprecated Use {@link ShowingClearAllDialog}. */
  public get showingClearAllDialog(): boolean {
    return this.ShowingClearAllDialog;
  }
  /** @deprecated Use {@link ShowingClearAllDialog}. */
  public set showingClearAllDialog(value: boolean) {
    this.ShowingClearAllDialog = value;
  }
  constructor(private markdownService: MarkdownService, private cd: ChangeDetectorRef) {}

  public SendCurrentMessage(): void {
    if (this.CurrentMessage.trim() !== '') {
      this.SendMessage(this.CurrentMessage, 'User', 'user', null);
      this.CurrentMessage = ''; // Clear the input field
    }
  }

  public HandleInputChange(event: any) {
    const val = this.TheInput?.nativeElement.value;
    this.InternalAllowSend = this.AllowSend && (val ? val.length > 0 : false);
    this.resizeTextInput();
  }

  /** @deprecated Use {@link HandleInputChange}. */
  public handleInputChange(event: any) {
    return this.HandleInputChange(event);
  }

  protected resizeTextInput() {
    try {
      const textarea = this.TheInput?.nativeElement;
      if (textarea) {
        textarea.style.height = 'auto'; // Reset height to recalculate
        textarea.style.height = `${textarea.scrollHeight}px`; // Set to scrollHeight    
      }
    }
    catch (e) {
      LogError(e);
    }
  }


  public SendMessage(message: string, senderName: string, senderType: 'user' | 'ai', id: any, fireEvent: boolean = true): void {
    const newMessage = new ChatMessage(message, senderName, senderType, id);
    this.AppendMessage(newMessage, fireEvent);  
  }

  public SendUserMessage(message: string) {
    this.SendMessage(message, 'User', 'user', null);
  }

  public HandleClearChat() {
    this.ClearChatRequested.emit();
  }

  public ClearAllMessages() {
    this.Messages = [];
    this.messagesContainer.nativeElement.innerHTML = `<span>${this.InitialMessage}</span>`;

    this.ScrollMessagesToBottom();

    this.cd.detectChanges(); // Manually trigger change detection

    this.FocusTextArea();
    this.ShowingClearAllDialog = false;
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected FocusTextArea() {
    setTimeout(() => this.TheInput?.nativeElement.focus(), 0); // use a timeout to ensure that angular has updated the DOM
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected async AppendMessage(message: ChatMessage, fireEvent: boolean = true) {
    const messageWrapElement = document.createElement('div');
    messageWrapElement.className = "chat-message-wrap";
    const imageElement = document.createElement('span');
    if (message.senderType === 'ai') {
      if (this.AIImageURL) {
        const img = document.createElement('img');
        img.src = this.AIImageURL;
        img.style.maxWidth = '24px';
        imageElement.appendChild(img);
      }
      else
        imageElement.classList.add('fa-solid', 'fa-robot');
    }
    else {
      imageElement.classList.add('fa-solid', 'fa-user');
    }
    imageElement.classList.add("chat-message-image");

    messageWrapElement.appendChild(imageElement);
    const messageElement = document.createElement('div');
    messageElement.innerHTML = await this.markdownService.parse(message.message);
    messageElement.className = "chat-message";  
    if (message.senderType === 'ai') {
      messageElement.classList.add('chat-message-ai');
    }
    messageWrapElement.appendChild(messageElement);
    void this.markdownService.RenderMath(messageElement);

    this.Messages.push(message);
    if (this.Messages.length === 1) {
      // clear out the default message
      this.messagesContainer.nativeElement.innerHTML = '';
    }
    this.messagesContainer.nativeElement.appendChild(messageWrapElement);       
    if (fireEvent)
      this.MessageAdded.emit(message); 

    this.ScrollMessagesToBottom(false);

    this.cd.detectChanges(); // Manually trigger change detection
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected ScrollMessagesToBottom(animate: boolean = true): void {
    try {
      if (animate) {
        const element = this.messagesContainer.nativeElement;
        element.scrollTo({
          top: element.scrollHeight,
          behavior: 'smooth'  // This enables the smooth scrolling
        });      
      }
      else {
        this.messagesContainer.nativeElement.scrollTop = this.messagesContainer.nativeElement.scrollHeight;
      }
    } catch(err) {}
  }


  public ShowScrollToBottomButton: boolean = false;

  HandleCheckScroll(): void {
    const element = this.messagesContainer.nativeElement;
    if (element.scrollHeight - element.scrollTop > element.clientHeight) {
      this.ShowScrollToBottomButton = true;
    } else {
      this.ShowScrollToBottomButton = false;
    }
  }

  /** @deprecated Use {@link HandleCheckScroll}. */
  handleCheckScroll(): void {
    return this.HandleCheckScroll();
  }
}
