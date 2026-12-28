<script lang="ts">
  import type { Snippet } from 'svelte';

  interface FormSectionProps {
    SectionKey: string;
    Title: string;
    Subtitle?: string;
    Expanded: boolean;
    Collapsible?: boolean;
    Count?: number;
    DirtyCount?: number;
    ErrorCount?: number;
    OnToggle?: (sectionKey: string) => void;
    children?: Snippet;
  }

  let {
    SectionKey,
    Title,
    Subtitle,
    Expanded,
    Collapsible = true,
    Count,
    DirtyCount = 0,
    ErrorCount = 0,
    OnToggle,
    children,
  }: FormSectionProps = $props();

  const isExpanded = $derived(!Collapsible || Expanded);

  function handleToggle(): void {
    if (Collapsible) {
      OnToggle?.(SectionKey);
    }
  }
</script>

<section
  class="mj-form-section"
  data-mj-ui-layer="L1S"
  data-mj-ui-name="FormSection"
  data-section-key={SectionKey}
  aria-label={Title}
>
  <button
    type="button"
    class="mj-form-section-header"
    data-collapsible={Collapsible ? 'true' : 'false'}
    aria-expanded={isExpanded}
    disabled={!Collapsible}
    onclick={handleToggle}
  >
    <span class="mj-form-section-heading">
      {#if Collapsible}
        <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
      {/if}
      <span>{Title}</span>
      {#if Subtitle}
        <span class="mj-form-toolbar-subtitle">{Subtitle}</span>
      {/if}
    </span>
    <span class="mj-form-section-meta">
      {#if Count !== undefined}
        <span class="mj-form-badge">{Count}</span>
      {/if}
      {#if DirtyCount > 0}
        <span class="mj-form-badge mj-form-badge-dirty">{DirtyCount} edited</span>
      {/if}
      {#if ErrorCount > 0}
        <span class="mj-form-badge mj-form-badge-error">
          {ErrorCount} error{ErrorCount === 1 ? '' : 's'}
        </span>
      {/if}
    </span>
  </button>
  {#if isExpanded}
    <div class="mj-form-section-content">
      {#if children}
        {@render children()}
      {/if}
    </div>
  {/if}
</section>
