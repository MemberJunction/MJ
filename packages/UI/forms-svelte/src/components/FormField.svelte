<script lang="ts">
  import { FormatDateInputValue, IsSafeCssColor } from '@memberjunction/forms-core';
  import type { MJFieldController, MJFormController } from '@memberjunction/entity-forms-core';
  import { CreateMJFieldState, type MJFieldSvelteSnapshot } from '../state/mj-form-state.js';

  interface FormFieldProps {
    Controller: MJFormController;
    FieldName: string;
    OnNavigate?: (entityName: string, recordId: string) => void;
  }

  let { Controller, FieldName, OnNavigate }: FormFieldProps = $props();

  const uid = $props.id();
  let fieldCtrl = $state<MJFieldController | null>(null);
  let snapshot = $state<MJFieldSvelteSnapshot>({
    Descriptor: null,
    LookupState: { Query: '', IsSearching: false, Options: [], Error: null },
  });
  let dropdownOpen = $state(false);
  let fkInputText = $state<string | null>(null);
  let highlightedIndex = $state(-1);

  $effect(() => {
    const adapter = CreateMJFieldState(Controller, FieldName);
    fieldCtrl = adapter.FieldController;
    const unsub = adapter.subscribe((next) => {
      snapshot = next;
    });
    return () => {
      unsub();
      adapter.Destroy();
      fieldCtrl = null;
    };
  });

  const descriptor = $derived(snapshot.Descriptor);
  const lookup = $derived(snapshot.LookupState);
  const hasError = $derived((descriptor?.Errors.length ?? 0) > 0);
  const inputId = $derived(`${uid}-${FieldName}`);
  const errorId = $derived(`${uid}-${FieldName}-error`);

  function handleNavigateFk(): void {
    const target = descriptor?.ForeignKeyTarget;
    if (!target) return;
    if (Controller.Navigate(target.EntityName, target.RecordId)) {
      OnNavigate?.(target.EntityName, target.RecordId);
    }
  }

  function handleFkKeyDown(event: KeyboardEvent): void {
    if (!fieldCtrl) return;
    if (!dropdownOpen) {
      if (event.key === 'ArrowDown') {
        dropdownOpen = true;
        void fieldCtrl.SearchForeignKey(fkInputText ?? '');
      }
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      dropdownOpen = false;
      fkInputText = null;
      highlightedIndex = -1;
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      highlightedIndex = lookup.Options.length > 0 ? Math.min(highlightedIndex + 1, lookup.Options.length - 1) : -1;
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      highlightedIndex = Math.max(highlightedIndex - 1, 0);
      return;
    }
    if (event.key === 'Enter' && highlightedIndex >= 0) {
      const selected = lookup.Options[highlightedIndex];
      if (selected) {
        event.preventDefault();
        fieldCtrl.SetValue(selected.RecordId, selected.DisplayText);
        fkInputText = null;
        dropdownOpen = false;
        highlightedIndex = -1;
      }
    }
  }
</script>

{#if descriptor && descriptor.CanRead && !descriptor.Field.Hidden}
  <div
    class="mj-form-field"
    data-mj-ui-layer="L1S"
    data-mj-ui-name="FormField"
    data-field-name={descriptor.Field.Name}
    data-span={descriptor.Field.ColumnSpan}
    data-invalid={hasError ? 'true' : 'false'}
  >
    <div class="mj-form-field-label-row">
      <label class="mj-form-field-label" for={descriptor.EffectiveReadOnly ? undefined : inputId}>
        {descriptor.Field.DisplayName}
      </label>
      {#if descriptor.Field.Required && !descriptor.EffectiveReadOnly}
        <span class="mj-form-field-required" aria-hidden="true">*</span>
      {/if}
      {#if descriptor.IsDirty}
        <span class="mj-form-field-dirty-dot" title="Modified" aria-label="Modified"></span>
      {/if}
    </div>

    {#if descriptor.EffectiveReadOnly}
      {#if descriptor.IsEmpty}
        <span class="mj-form-field-value mj-form-field-value-empty">—</span>
      {:else if descriptor.ForeignKeyTarget}
        <div class="mj-form-field-value">
          <button type="button" class="mj-form-fk-link" onclick={handleNavigateFk}>
            {descriptor.ForeignKeyTarget.DisplayText}
          </button>
        </div>
      {:else if descriptor.Field.EditorKind === 'color'}
        <div class="mj-form-field-value mj-form-color-swatch">
          {#if IsSafeCssColor(descriptor.RawValue)}
            <span class="mj-form-color-chip" style:background-color={String(descriptor.RawValue).trim()}></span>
          {/if}
          <span>{descriptor.FormattedValue}</span>
        </div>
      {:else if descriptor.LinkHref}
        <div class="mj-form-field-value">
          <a
            href={descriptor.LinkHref}
            target={descriptor.Field.LinkType === 'url' ? '_blank' : undefined}
            rel={descriptor.Field.LinkType === 'url' ? 'noopener noreferrer' : undefined}
            class="mj-form-fk-link"
          >
            {descriptor.FormattedValue}
          </a>
        </div>
      {:else}
        <div class="mj-form-field-value">{descriptor.FormattedValue}</div>
      {/if}
    {:else if descriptor.Field.EditorKind === 'checkbox'}
      <label class="mj-form-checkbox-row" for={inputId}>
        <input
          id={inputId}
          type="checkbox"
          checked={Boolean(descriptor.RawValue)}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          onchange={(e) => fieldCtrl?.SetValue((e.currentTarget as HTMLInputElement).checked)}
        />
        <span>{Boolean(descriptor.RawValue) ? 'Yes' : 'No'}</span>
      </label>
    {:else if descriptor.Field.EditorKind === 'dropdown' && descriptor.Field.Options}
      <select
        id={inputId}
        class="mj-form-field-select"
        value={descriptor.RawValue === null || descriptor.RawValue === undefined ? '' : String(descriptor.RawValue)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        onchange={(e) => {
          const val = (e.currentTarget as HTMLSelectElement).value;
          fieldCtrl?.SetValue(val === '' ? null : val);
        }}
      >
        {#if !descriptor.Field.Required}
          <option value="">— Select —</option>
        {/if}
        {#each descriptor.Field.Options as opt (opt.Value)}
          <option value={opt.Value}>{opt.Label}</option>
        {/each}
      </select>
    {:else if descriptor.Field.EditorKind === 'fk-autocomplete'}
      <div class="mj-form-fk-picker">
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={dropdownOpen}
          aria-autocomplete="list"
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? errorId : undefined}
          class="mj-form-field-input"
          placeholder={`Search ${descriptor.Field.RelatedEntityName ?? descriptor.Field.DisplayName}…`}
          value={fkInputText !== null ? fkInputText : descriptor.FormattedValue}
          onfocus={() => {
            dropdownOpen = true;
            if (lookup.Options.length === 0) {
              void fieldCtrl?.SearchForeignKey(fkInputText ?? '');
            }
          }}
          onblur={() => {
            dropdownOpen = false;
            fkInputText = null;
            highlightedIndex = -1;
          }}
          onkeydown={handleFkKeyDown}
          oninput={(e) => {
            const q = (e.currentTarget as HTMLInputElement).value;
            fkInputText = q;
            dropdownOpen = true;
            highlightedIndex = -1;
            if (q.trim().length === 0) {
              fieldCtrl?.SetValue(null);
            }
            fieldCtrl?.ScheduleForeignKeySearch(q);
          }}
        />
        {#if dropdownOpen}
          <div class="mj-form-fk-dropdown" role="listbox">
            {#if lookup.IsSearching}
              <div class="mj-form-fk-option">Searching…</div>
            {:else if lookup.Error}
              <div class="mj-form-field-error">{lookup.Error}</div>
            {:else if lookup.Options.length === 0}
              <div class="mj-form-fk-option">No matching records</div>
            {:else}
              {#each lookup.Options as option, idx (option.RecordId)}
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === highlightedIndex}
                  class="mj-form-fk-option"
                  onmousedown={(e) => {
                    e.preventDefault();
                    fieldCtrl?.SetValue(option.RecordId, option.DisplayText);
                    fkInputText = null;
                    dropdownOpen = false;
                    highlightedIndex = -1;
                  }}
                >
                  <span>{option.DisplayText}</span>
                  {#if option.Subtitle}
                    <span class="mj-form-fk-option-sub">{option.Subtitle}</span>
                  {/if}
                </button>
              {/each}
            {/if}
          </div>
        {/if}
      </div>
    {:else if descriptor.Field.EditorKind === 'textarea' || descriptor.Field.EditorKind === 'code' || descriptor.Field.EditorKind === 'html' || descriptor.Field.EditorKind === 'markdown'}
      <textarea
        id={inputId}
        class="mj-form-field-textarea"
        value={descriptor.RawValue === null || descriptor.RawValue === undefined ? '' : String(descriptor.RawValue)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        oninput={(e) => fieldCtrl?.SetValue((e.currentTarget as HTMLTextAreaElement).value)}
      ></textarea>
    {:else if descriptor.Field.EditorKind === 'date' || descriptor.Field.EditorKind === 'datetime'}
      <input
        id={inputId}
        type={descriptor.Field.EditorKind === 'date' ? 'date' : 'datetime-local'}
        class="mj-form-field-input"
        value={FormatDateInputValue(descriptor.RawValue, descriptor.Field.EditorKind)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        oninput={(e) => fieldCtrl?.SetValue((e.currentTarget as HTMLInputElement).value)}
      />
    {:else if descriptor.Field.EditorKind === 'number' || descriptor.Field.EditorKind === 'currency'}
      <input
        id={inputId}
        type="number"
        class="mj-form-field-input"
        value={descriptor.RawValue === null || descriptor.RawValue === undefined ? '' : String(descriptor.RawValue)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        oninput={(e) => fieldCtrl?.SetValue((e.currentTarget as HTMLInputElement).value)}
      />
    {:else}
      <input
        id={inputId}
        type="text"
        class="mj-form-field-input"
        value={descriptor.RawValue === null || descriptor.RawValue === undefined ? '' : String(descriptor.RawValue)}
        aria-invalid={hasError || undefined}
        aria-describedby={hasError ? errorId : undefined}
        oninput={(e) => fieldCtrl?.SetValue((e.currentTarget as HTMLInputElement).value)}
      />
    {/if}

    {#if hasError}
      <div id={errorId} class="mj-form-field-error" role="alert">
        {descriptor.Errors.map((e) => e.Message).join('; ')}
      </div>
    {/if}
  </div>
{/if}
