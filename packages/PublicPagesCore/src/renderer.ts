/**
 * @fileoverview Nonce- or hash-protected SSR document renderer for MJ Pages.
 *
 * Pipeline: sanitize spec → apply the visitor's split-test variant → render visible blocks
 * through the {@link BlockRegistry} → wrap in an HTML5 document and authorize the emitted inline content.
 * @module @memberjunction/public-pages-core
 */
import { BlockRegistry, MAX_ISLAND_SLOT_TEXT_LENGTH, RenderIslandMarkup, type BlockRenderContext, type IslandKind } from './block-registry.js';
import { CompileBrandKitCssVariables, type CompileBrandKitCssInput, type CompiledBrandKitCss } from './brand-css.js';
import { BuildPageCspHeader, GenerateCspNonce, IsValidCspNonce, NormalizeCspOrigins, Sha256Base64 } from './csp.js';
import { EscapeAttribute, EscapeHtml, SanitizeUrl, SerializeJsonForScript } from './escape.js';
import { IsValidVariantKey, SanitizePageSpec } from './validator.js';
import { ApplyVariantOverrides } from './variants.js';
import type { IPageBlock, IPageSpec, PageJsonObject } from './types.js';

/** Robots directive tokens accepted in the `robots` meta tag. */
const ROBOTS_TOKENS = new Set<string>(['index', 'noindex', 'follow', 'nofollow', 'noarchive', 'nosnippet']);

/** Base stylesheet for core blocks. Reads only `--mj-page-*` tokens produced by the BrandKit compiler. */
export const PAGE_BASE_CSS = [
    '*,*::before,*::after{box-sizing:border-box}',
    'html{-webkit-text-size-adjust:100%}',
    'body{margin:0;background:var(--mj-page-bg);color:var(--mj-page-text);font-family:var(--mj-page-font-body);line-height:1.6}',
    'h1,h2,h3,h4{font-family:var(--mj-page-font-heading);line-height:1.2;margin:0 0 .6em}',
    'a{color:var(--mj-page-primary)}',
    'img{max-width:100%;height:auto;border-radius:var(--mj-page-radius)}',
    '.mjp-container{max-width:72rem;margin:0 auto;padding:0 1.5rem}',
    '.mjp-artifact{max-width:100%;overflow-wrap:anywhere}',
    '.mjp-artifact-chrome-content-only{margin:0;padding:0;border:0}',
    '.mjp-artifact-chrome-minimal{padding-block:.5rem}',
    '.mjp-artifact-chrome-full{padding:1rem;border:1px solid currentColor;border-radius:var(--mj-page-radius)}',
    '.mjp-artifact-header{display:flex;align-items:center;flex-wrap:wrap;gap:.65rem;margin-bottom:.75rem}',
    '.mjp-artifact-badge,.mjp-artifact-pill{font-size:.8em;padding:.15em .65em;border:1px solid currentColor;border-radius:1em}',
    '.mjp-artifact-open{margin-inline-start:auto;font-size:.875em}',
    '.mjp-artifact-warning,.mjp-artifact-unavailable{padding:.5em 1em;border-inline-start:.25em solid currentColor}',
    '.mjp-artifact-video,.mjp-artifact-audio{display:block;width:100%;max-height:100%}',
    '.mjp-artifact-scroll{overflow:auto;max-height:100%}',
    '.mjp-artifact-table{border-collapse:collapse;width:100%;text-align:start}',
    '.mjp-artifact-table :is(th,td){padding:.5em .75em;border-block-end:1px solid currentColor;text-align:start}',
    '.mjp-artifact-slide{position:relative;overflow:hidden;container-type:inline-size;margin-block:1em}',
    '.mjp-artifact-item{position:absolute;overflow:auto;font-size:clamp(.75rem,2cqi,2rem)}',
    '.mjp-artifact-item img{display:block;max-height:100%;object-fit:contain}',
    '.mjp-block{padding:var(--mj-page-section-spacing) 0}',
    '.mjp-hero{background:var(--mj-page-surface)}',
    '.mjp-hero-grid,.mjp-split{display:grid;gap:2.5rem;align-items:center;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr))}',
    '.mjp-split.mjp-reverse .mjp-split-image{order:-1}',
    '.mjp-align-center{text-align:center}',
    '.mjp-hero-title{font-size:clamp(2rem,5vw,3.5rem)}',
    '.mjp-eyebrow{text-transform:uppercase;letter-spacing:.08em;font-size:.85rem;color:var(--mj-page-text-muted);margin:0 0 .75rem}',
    '.mjp-lead{font-size:1.2rem;color:var(--mj-page-text-muted)}',
    '.mjp-actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.5rem}',
    '.mjp-button{display:inline-block;padding:.75rem 1.4rem;border-radius:var(--mj-page-button-radius);font-weight:600;text-decoration:none;border:2px solid var(--mj-page-primary)}',
    '.mjp-button-primary{background:var(--mj-page-primary);color:var(--mj-page-on-primary)}',
    '.mjp-button-secondary{background:transparent;color:var(--mj-page-primary)}',
    '.mjp-tone-primary .mjp-button-secondary,.mjp-tone-accent .mjp-button-secondary{border-color:currentColor;color:inherit}',
    '.mjp-stat-grid{display:grid;gap:1.5rem;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));margin:0}',
    '.mjp-stat{display:flex;flex-direction:column-reverse}',
    '.mjp-stat-value{margin:0;font-size:2.4rem;font-weight:700;color:var(--mj-page-primary)}',
    '.mjp-stat-label,.mjp-stat-description{margin:0;color:var(--mj-page-text-muted)}',
    '.mjp-prose{max-width:48rem}',
    '.mjp-faq-item{border-bottom:1px solid var(--mj-page-border);padding:1rem 0}',
    '.mjp-faq-item summary{cursor:pointer;font-weight:600}',
    '.mjp-cta{text-align:center}',
    '.mjp-cta .mjp-actions{justify-content:center}',
    '.mjp-tone-primary{background:var(--mj-page-primary);color:var(--mj-page-on-primary)}',
    '.mjp-tone-accent{background:var(--mj-page-accent);color:var(--mj-page-on-accent)}',
    '.mjp-tone-surface{background:var(--mj-page-surface)}',
    '.mjp-nav,.mjp-footer{padding:1rem 0}',
    '.mjp-nav{border-bottom:1px solid var(--mj-page-border)}',
    '.mjp-nav-inner,.mjp-footer-inner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:1rem}',
    '.mjp-nav-brand{display:flex;align-items:center;gap:.5rem;font-weight:700;color:var(--mj-page-text);text-decoration:none}',
    '.mjp-nav-logo{height:2rem;width:auto}',
    '.mjp-nav-links,.mjp-footer-links{display:flex;flex-wrap:wrap;gap:1.25rem;list-style:none;margin:0;padding:0}',
    '.mjp-footer{border-top:1px solid var(--mj-page-border);color:var(--mj-page-text-muted);font-size:.9rem}',
    'mj-page-island{display:block;min-height:6rem;border:1px dashed var(--mj-page-border);border-radius:var(--mj-page-radius);padding:1.5rem}',
    'mj-page-island[data-island-state="hydrated"]{border:0;padding:0}',
    '.mjp-island-fallback{color:var(--mj-page-text-muted)}',
    'mj-page-island[data-island-state="error"]{border-style:solid}',
    '.mjp-island-form{display:grid;gap:1rem;max-width:32rem}',
    '.mjp-field{display:grid;gap:.35rem}',
    '.mjp-field label{font-weight:600}',
    '.mjp-field input,.mjp-field textarea{font:inherit;color:var(--mj-page-text);background:var(--mj-page-bg);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius);padding:.6rem .75rem}',
    '.mjp-field input:focus-visible,.mjp-field textarea:focus-visible,.mjp-button:focus-visible{outline:2px solid var(--mj-page-primary);outline-offset:2px}',
    'button.mjp-button{font:inherit;cursor:pointer}',
    'button.mjp-button:disabled{opacity:.6;cursor:default}',
    '.mjp-island-status{margin:0;color:var(--mj-page-text-muted)}',
    '.mjp-island-status[role="alert"],.mjp-island-error{color:var(--mj-page-text)}',
    '.mjp-island-error{display:grid;gap:.75rem;justify-items:start}',
    '.mjp-island-checkout{display:grid;gap:.5rem;justify-items:start;background:var(--mj-page-surface);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius);padding:1.5rem}',
    '.mjp-checkout-plan{margin:0;font-weight:600}',
    '.mjp-checkout-price{margin:0;font-size:1.6rem;font-weight:700;color:var(--mj-page-primary)}',
    '.mjp-checkout-summary{margin:0;color:var(--mj-page-text-muted)}',
    '.mjp-island-widget{display:grid;gap:.75rem;justify-items:start}',
    '.mjp-widget-panel{background:var(--mj-page-surface);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius);padding:1rem 1.25rem}',
    '.mjp-island-slot{color:var(--mj-page-text-muted)}',
    'mj-pages-beacon{display:none}',
    '.mjp-skip{position:absolute;left:-999px}',
    '.mjp-skip:focus{left:1rem;top:1rem;background:var(--mj-page-bg);padding:.5rem}',
    '@media (prefers-reduced-motion: reduce){*{scroll-behavior:auto}}',
].join('\n');

/** How long a src-loaded island waits for its custom element to be defined before failing. */
export const ISLAND_DEFINE_TIMEOUT_MS = 8000; // UX limit: a module that has not defined its element within 8s is treated as failed (retry offered)
/**
 * How long a source-less `custom-island` waits for its custom element to be defined (upgraded)
 * before failing to an accessible error + Retry. Islands that supply fallback text render that
 * immediately instead and keep waiting for the upgrade in the background for the same bound.
 */
export const CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS = 8000; // UX limit: matches ISLAND_DEFINE_TIMEOUT_MS so every custom element gets the same definition budget
/** How long a native form waits for a host `mj-page-island-submit` listener to Acknowledge/Reject. */
export const FORM_SUBMIT_ACK_TIMEOUT_MS = 15000; // UX limit: a host persistence call slower than 15s is treated as failed (values kept, Retry offered)
/** Most fields a natively hydrated form island renders from `Config.Fields`. */
export const MAX_NATIVE_FORM_FIELDS = 12; // ResourceGuard: bounds DOM built from untrusted island config
/** Event a native form island dispatches (cancelable) when it has no `ActionUrl`, asking the host to persist the submission. */
export const PAGE_ISLAND_SUBMIT_EVENT = 'mj-page-island-submit';

/**
 * `detail` of the cancelable {@link PAGE_ISLAND_SUBMIT_EVENT}. A host integration claims the
 * submission by calling `event.preventDefault()` synchronously, then calls `Acknowledge()` once it
 * has durably accepted the values (asynchronously is fine) or `Reject(message)` on failure. With no
 * claiming listener, no acknowledgement within {@link FORM_SUBMIT_ACK_TIMEOUT_MS}, or a rejection,
 * the form keeps the visitor's values and shows an error with Retry — never a false success.
 */
export interface PageIslandSubmitDetail {
    IslandID: string;
    FormKey: string | null;
    PageID: string | null;
    VariantKey: string | null;
    Fields: Record<string, string>;
    Acknowledge: () => void;
    Reject: (message?: string) => void;
}

/**
 * Context object passed to custom island module `mount(el, ctx)` / `hydrate(el, ctx)` functions
 * and attached to mounted custom elements as `element.islandContext`.
 */
export interface PageIslandMountContext {
    Kind: string;
    ID: string;
    Key: string | null;
    WidgetCode: string | null;
    ConversionEventType: string | null;
    PageID: string | null;
    VariantKey: string | null;
    Config: PageJsonObject;
    /** Emits a conversion/engagement beacon to `/pages/_beacon` when analytics consent is granted. */
    EmitBeacon: (eventType: string, properties?: PageJsonObject) => void;
}

/**
 * Island + beacon bootstrapper (inline module script, nonce-protected). Defines the
 * `mj-page-island` / `mj-pages-beacon` elements and hydrates every island on intersection:
 *
 * - `data-island-src` (allowlisted by {@link RenderIslandMarkup}): the module is loaded with
 *   `import()` (the nonce propagates, so `'strict-dynamic'` admits it); an exported `mount` /
 *   `hydrate(el, ctx)` function owns the island, otherwise `data-island-component` is awaited via
 *   `customElements.whenDefined` and mounted, otherwise the built-in adapter for the kind runs.
 * - No src: built-in adapters render real interactive DOM — `form` (`<form class="mjp-island-form">`
 *   with `Config.Fields` or Name/Email; see "Form submission" below), `checkout` (summary card + CTA
 *   that emits `Checkout Start`), `widget` (disclosure toggle + panel, `Widget Open`), `custom`
 *   (mounts the custom element once it is defined — bounded by
 *   {@link CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS} — or, when the block supplies fallback text, mounts it
 *   immediately with that text visible; with neither a definition nor fallback text it fails).
 *   A mounted element counts as upgraded only when it is an instance of the registered constructor
 *   AND matches `:defined` — a constructor that throws is *reported*, not thrown, leaving a failed
 *   (`HTMLUnknownElement` or non-`:defined`) element, so `data-upgrade-state="failed"` is set and,
 *   without fallback text, the island fails to the error state with Retry instead of "hydrated".
 *
 * Form submission succeeds ONLY when (a) `data-island-action` is set and the POST returns a 2xx, or
 * (b) with no action URL, a host listener claims the cancelable {@link PAGE_ISLAND_SUBMIT_EVENT}
 * (`preventDefault()`) and calls `detail.Acknowledge()` within {@link FORM_SUBMIT_ACK_TIMEOUT_MS}.
 * Only then does the form lock, show its success message, emit `mj-page-form-submit`, and send the
 * `Form Submit` beacon. Otherwise (`data-form-error` = `http` / `network` / `no-handler` /
 * `rejected` / `timeout`) the entered values stay, an alert explains the failure, and the submit
 * button becomes an enabled Retry.
 *
 * Each submission delivers an immutable snapshot of the field values taken when it began (tagged
 * with a per-form sequence number). While it is pending the form is `aria-busy` and its inputs are
 * read-only (`beforeinput` is cancelled and stray `input` events are reverted to the snapshot), so
 * the visitor cannot edit what is in flight. An acknowledgement confirms only its own sequence and
 * only the snapshot: if the fields no longer match it (a programmatic edit), the form stays an
 * editable draft with `data-form-received="previous"` and says the PREVIOUS submission was received
 * — it never claims the edited values were sent. `mj-page-form-submit` always carries the snapshot.
 *
 * Success sets `data-island-state="hydrated"` and removes `.mjp-island-fallback`; failure sets
 * `data-island-state="error"` with an accessible `role="alert"` message and a Retry button.
 * Everything is built with DOM APIs (`textContent`, `setAttribute`) — island config is untrusted.
 * Beacons are sent only when a consented `<mj-pages-beacon>` element is present.
 */
export const PAGE_ISLAND_BOOTSTRAP_SCRIPT = `for(const tag of ['mj-page-island','mj-pages-beacon']){if(!customElements.get(tag)){customElements.define(tag,class extends HTMLElement{});}}
const beacon=document.querySelector('mj-pages-beacon[data-endpoint]');const bd=beacon?beacon.dataset:null;
const send=(type,props)=>{if(!bd||!navigator.sendBeacon)return;try{navigator.sendBeacon(bd.endpoint,new Blob([JSON.stringify({PageID:bd.pageId,VariantKey:bd.variantKey||null,VariantID:bd.variantId||null,SplitTestID:bd.splitTestId||null,EventType:type,SessionID:bd.sessionId||null,Properties:props||{}})],{type:'text/plain;charset=UTF-8'}));}catch(_e){}};
const h=(tag,attrs,kids)=>{const n=document.createElement(tag);for(const k of Object.keys(attrs||{})){const v=attrs[k];if(v===null||v===undefined||v===false)continue;if(k==='text'){n.textContent=String(v);}else{n.setAttribute(k,v===true?'':String(v));}}for(const c of kids||[]){if(c)n.appendChild(c);}return n;};
const str=(v,max)=>typeof v==='string'&&v.trim().length>0?v.trim().slice(0,max):null;
const readConfig=(el)=>{try{const c=JSON.parse(el.dataset.islandConfig||'{}');return c&&typeof c==='object'&&!Array.isArray(c)?c:{};}catch(_e){return {};}};
const clear=(el)=>{while(el.firstChild){el.removeChild(el.firstChild);}};
const internalBeaconEvents=new WeakSet();
const emitFromIsland=(el,type,props)=>{if(typeof type!=='string'||!type.trim())return;const extra=props&&typeof props==='object'&&!Array.isArray(props)?props:{};send(type.trim(),{IslandID:el.dataset.islandId||el.dataset.islandBlockId||'',...(el.dataset.islandWidgetCode?{WidgetCode:el.dataset.islandWidgetCode}:{}),...extra});};
const ctxOf=(el,cfg)=>({Kind:el.dataset.islandKind||'',ID:el.dataset.islandId||el.dataset.islandBlockId||'',Key:el.dataset.islandKey||null,WidgetCode:el.dataset.islandWidgetCode||null,ConversionEventType:el.dataset.islandConversionEvent||null,PageID:document.body.dataset.pageId||null,VariantKey:document.body.dataset.variantKey||null,Config:cfg,EmitBeacon:(type,props)=>emitFromIsland(el,type,props)});
const finish=(el,state)=>{el.querySelectorAll('.mjp-island-fallback').forEach((f)=>f.remove());el.dataset.islandState=state;el.setAttribute('aria-busy','false');el.dispatchEvent(new CustomEvent('mj-page-island-'+state,{bubbles:true,detail:{kind:el.dataset.islandKind,id:el.dataset.islandId}}));};
const FIELD_TYPES=new Set(['text','email','tel','number','url','textarea']);
function formFields(cfg){const out=[];for(const f of Array.isArray(cfg.Fields)?cfg.Fields.slice(0,${MAX_NATIVE_FORM_FIELDS}):[]){if(!f||typeof f!=='object')continue;const name=str(f.Name,64);if(!name||!/^[A-Za-z][A-Za-z0-9_]*$/.test(name))continue;out.push({Name:name,Label:str(f.Label,120)||name,Type:FIELD_TYPES.has(f.Type)?f.Type:'text',Required:f.Required===true});}
return out.length>0?out:[{Name:'Name',Label:'Name',Type:'text',Required:true},{Name:'Email',Label:'Email',Type:'email',Required:true}];}
const submitError=(code,hostMessage)=>Object.assign(new Error(code),{code,hostMessage:hostMessage||null});
const ackTimer=(ms)=>{let t;const p=new Promise((_r,reject)=>{t=setTimeout(()=>reject(submitError('timeout')),ms);});return {p,cancel:()=>clearTimeout(t)};};
async function requestHostAck(el,payload){let ack,nack;const result=new Promise((resolve,reject)=>{ack=resolve;nack=reject;});result.catch(()=>{});
const ev=new CustomEvent('${PAGE_ISLAND_SUBMIT_EVENT}',{bubbles:true,cancelable:true,detail:{...payload,Acknowledge:()=>ack(true),Reject:(m)=>nack(submitError('rejected',str(m,300)))}});
if(el.dispatchEvent(ev))throw submitError('no-handler');const timer=ackTimer(${FORM_SUBMIT_ACK_TIMEOUT_MS});try{await Promise.race([result,timer.p]);}finally{timer.cancel();}}
async function deliverForm(el,c,values){const action=el.dataset.islandAction;const page={PageID:document.body.dataset.pageId||null,VariantKey:document.body.dataset.variantKey||null};
if(!action){await requestHostAck(el,{IslandID:c.ID,FormKey:c.Key,...page,Fields:{...values}});return;}
let r;try{r=await fetch(action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({IslandID:c.ID,FormKey:c.Key,...page,Fields:values})});}catch(_e){throw submitError('network');}
if(!r||!r.ok)throw submitError('http');}
const FORM_ERRORS={'no-handler':'This form is not connected to a submission service, so nothing was sent. Please try again later.'};
const FORM_PREVIOUS_RECEIVED='Your previous submission was received. Your newer changes have not been sent yet, so submit again to send them.';
const hasOwn=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const formValues=(form)=>{const values={};new FormData(form).forEach((v,k)=>{values[k]=typeof v==='string'?v:'';});return values;};
const sameValues=(a,b)=>{const ka=Object.keys(a);return ka.length===Object.keys(b).length&&ka.every((k)=>hasOwn(b,k)&&a[k]===b[k]);};
const formInputs=(form)=>form.querySelectorAll('input,textarea');
const lockForm=(form,locked)=>{form.setAttribute('aria-busy',String(locked));formInputs(form).forEach((n)=>{n.readOnly=locked;});};
function guardPendingEdits(form,st){form.addEventListener('beforeinput',(ev)=>{if(st.pending)ev.preventDefault();});
form.addEventListener('input',(ev)=>{const t=ev.target;if(st.pending&&t&&typeof t.name==='string'&&hasOwn(st.pending,t.name))t.value=st.pending[t.name];});}
function formField(c,f){const id='mjp-'+c.ID+'-'+f.Name;const auto=f.Type==='email'?'email':f.Name.toLowerCase()==='name'?'name':null;
const input=f.Type==='textarea'?h('textarea',{id,name:f.Name,rows:'4',required:f.Required}):h('input',{id,name:f.Name,type:f.Type,required:f.Required,autocomplete:auto});
return h('div',{class:'mjp-field'},[h('label',{for:id,text:f.Label+(f.Required?' *':'')}),input]);}
function hydrateForm(el,cfg){const c=ctxOf(el,cfg);const form=h('form',{class:'mjp-island-form','data-form-key':c.Key,'data-form-state':'ready'});
for(const f of formFields(cfg)){form.appendChild(formField(c,f));}
const ui={submit:h('button',{type:'submit',class:'mjp-button mjp-button-primary',text:str(cfg.SubmitLabel,80)||'Submit'}),status:h('p',{class:'mjp-island-status',role:'status','aria-live':'polite'})};
form.appendChild(ui.submit);form.appendChild(ui.status);const st={seq:0,pending:null};guardPendingEdits(form,st);
form.addEventListener('submit',(ev)=>{ev.preventDefault();submitForm(el,c,cfg,form,ui,st);});
return form;}
async function submitForm(el,c,cfg,form,ui,st){if(form.dataset.formState==='submitting'||form.dataset.formState==='submitted'||!form.reportValidity())return;
const snapshot=Object.freeze(formValues(form));const seq=++st.seq;st.pending=snapshot;
form.dataset.formState='submitting';delete form.dataset.formError;delete form.dataset.formReceived;lockForm(form,true);ui.submit.disabled=true;ui.status.setAttribute('role','status');ui.status.textContent='Sending…';
let failure=null;try{await deliverForm(el,c,snapshot);}catch(e){failure=e||submitError('network');}
if(seq!==st.seq)return;st.pending=null;lockForm(form,false);
if(failure){formFailed(form,cfg,ui,failure);return;}
formReceived(el,c,cfg,form,ui,snapshot);}
function formFailed(form,cfg,ui,e){const code=e&&e.code?e.code:'network';form.dataset.formState='error';form.dataset.formError=code;ui.submit.disabled=false;ui.submit.textContent=str(cfg.RetryLabel,80)||'Retry';
ui.status.setAttribute('role','alert');ui.status.textContent=(e&&e.hostMessage)||str(cfg.ErrorMessage,300)||FORM_ERRORS[code]||'Your submission could not be sent. Please try again.';}
function formReceived(el,c,cfg,form,ui,snapshot){const detail={IslandID:c.ID,FormKey:c.Key};
if(sameValues(formValues(form),snapshot)){form.dataset.formState='submitted';form.dataset.formReceived='current';form.querySelectorAll('input,textarea,button').forEach((n)=>{n.disabled=true;});ui.status.textContent=str(cfg.SuccessMessage,300)||'Thanks! Your submission was received.';}
else{form.dataset.formState='ready';form.dataset.formReceived='previous';ui.submit.disabled=false;ui.submit.textContent=str(cfg.SubmitLabel,80)||'Submit';ui.status.textContent=FORM_PREVIOUS_RECEIVED;}
ui.status.setAttribute('role','status');const fev=new CustomEvent('mj-page-form-submit',{bubbles:true,detail:{...detail,Fields:{...snapshot}}});internalBeaconEvents.add(fev);el.dispatchEvent(fev);send('Form Submit',detail);}
function hydrateCheckout(el,cfg){const c=ctxOf(el,cfg);const card=h('div',{class:'mjp-island-checkout','data-checkout-key':c.Key,'data-checkout-state':'ready'});
const plan=str(cfg.Plan,120);const price=str(cfg.Price,60);const summary=str(cfg.Summary,300);
if(plan)card.appendChild(h('p',{class:'mjp-checkout-plan',text:plan}));if(price)card.appendChild(h('p',{class:'mjp-checkout-price',text:price}));if(summary)card.appendChild(h('p',{class:'mjp-checkout-summary',text:summary}));
const button=h('button',{type:'button',class:'mjp-button mjp-button-primary','data-mj-checkout':c.Key||'checkout',text:str(cfg.ButtonLabel,80)||'Continue to checkout'});const status=h('p',{class:'mjp-island-status',role:'status','aria-live':'polite'});
button.addEventListener('click',()=>{if(card.dataset.checkoutState==='started')return;card.dataset.checkoutState='started';button.disabled=true;status.textContent=str(cfg.StartedMessage,300)||'Starting secure checkout…';
const detail={IslandID:c.ID,CheckoutKey:c.Key};send('Checkout Start',detail);const cev=new CustomEvent('mj-page-checkout-start',{bubbles:true,detail});internalBeaconEvents.add(cev);el.dispatchEvent(cev);});
card.appendChild(button);card.appendChild(status);return card;}
function hydrateWidget(el,cfg){const c=ctxOf(el,cfg);const panelId='mjp-'+c.ID+'-panel';const wrap=h('div',{class:'mjp-island-widget','data-widget-key':c.Key});
const toggle=h('button',{type:'button',class:'mjp-button mjp-button-secondary','aria-expanded':'false','aria-controls':panelId,text:str(cfg.Label,80)||'Open'});
const panel=h('div',{id:panelId,class:'mjp-widget-panel',role:'region','aria-label':str(cfg.Title,120)||'Widget',hidden:true},[h('p',{text:str(cfg.Body,500)||'How can we help?'})]);
toggle.addEventListener('click',()=>{const open=toggle.getAttribute('aria-expanded')!=='true';toggle.setAttribute('aria-expanded',String(open));panel.hidden=!open;if(open)send('Widget Open',{IslandID:c.ID,WidgetKey:c.Key});});
wrap.appendChild(toggle);wrap.appendChild(panel);return wrap;}
const whenDefined=(tag,ms)=>{let t;return Promise.race([customElements.whenDefined(tag),new Promise((_r,reject)=>{t=setTimeout(()=>reject(new Error('Custom element '+tag+' was not defined.')),ms);})]).finally(()=>clearTimeout(t));};
const isDefinedState=(node)=>{try{return node.matches(':defined');}catch(_e){return true;}};
const isUpgraded=(node,tag)=>{const ctor=customElements.get(tag);return !!ctor&&node instanceof ctor&&isDefinedState(node);};
const settleUpgrade=(node,tag)=>{try{if(typeof customElements.upgrade==='function')customElements.upgrade(node);}catch(_e){}node.setAttribute('data-upgrade-state',isUpgraded(node,tag)?'upgraded':'failed');};
function mountElement(el,tag,cfg){const node=document.createElement(tag);const c=ctxOf(el,cfg);if(c.Key)node.setAttribute('data-island-key',c.Key);node.setAttribute('data-island-config',JSON.stringify(cfg));node.islandContext=c;
if(customElements.get(tag)){settleUpgrade(node,tag);}else{node.setAttribute('data-upgrade-state','pending');whenDefined(tag,${CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS}).then(()=>settleUpgrade(node,tag),()=>node.setAttribute('data-upgrade-state','timeout'));}
const slot=str(el.dataset.islandSlotText,${MAX_ISLAND_SLOT_TEXT_LENGTH});if(slot)node.appendChild(h('span',{class:'mjp-island-slot',text:slot}));return node;}
function mountUpgraded(el,tag,cfg){const node=mountElement(el,tag,cfg);
if(node.getAttribute('data-upgrade-state')==='failed'&&!str(el.dataset.islandSlotText,${MAX_ISLAND_SLOT_TEXT_LENGTH}))throw new Error('Custom element '+tag+' failed to construct.');return node;}
async function hydrateCustom(el,cfg){const tag=el.dataset.islandComponent;const slot=str(el.dataset.islandSlotText,${MAX_ISLAND_SLOT_TEXT_LENGTH});
if(tag){if(!customElements.get(tag)&&!slot)await whenDefined(tag,${CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS});return mountUpgraded(el,tag,cfg);}
if(slot)return h('div',{class:'mjp-island-slot',text:slot});throw new Error('Custom island has neither a component nor fallback content.');}
const ADAPTERS={form:hydrateForm,checkout:hydrateCheckout,widget:hydrateWidget,custom:hydrateCustom};
const attempts=new WeakMap();
function fail(el,message){clear(el);const retry=h('button',{type:'button',class:'mjp-button mjp-button-secondary mjp-island-retry',text:'Try again'});
retry.addEventListener('click',()=>{el.dataset.islandState='pending';hydrate(el);});el.appendChild(h('div',{class:'mjp-island-error',role:'alert'},[h('p',{text:message}),retry]));finish(el,'error');}
async function hydrate(el){if(el.dataset.islandState!=='pending')return;el.dataset.islandState='visible';el.setAttribute('aria-busy','true');
el.dispatchEvent(new CustomEvent('mj-page-island-visible',{bubbles:true,detail:{kind:el.dataset.islandKind,id:el.dataset.islandId}}));
const cfg=readConfig(el);const src=el.dataset.islandSrc;const tag=el.dataset.islandComponent;const adapter=ADAPTERS[el.dataset.islandKind];
const attempt=(attempts.get(el)||0)+1;attempts.set(el,attempt);
try{let node=null;if(src){const url=attempt>1?src+(src.includes('?')?'&':'?')+'mjp-retry='+attempt:src;const mod=await import(url);const mount=typeof mod.mount==='function'?mod.mount:typeof mod.hydrate==='function'?mod.hydrate:null;
if(mount){clear(el);await mount(el,ctxOf(el,cfg));finish(el,'hydrated');return;}
if(tag){await whenDefined(tag,${ISLAND_DEFINE_TIMEOUT_MS});node=mountUpgraded(el,tag,cfg);}}
if(!node&&tag&&customElements.get(tag)){node=mountUpgraded(el,tag,cfg);}
if(!node){if(!adapter)throw new Error('Unsupported island kind.');node=await adapter(el,cfg);}
clear(el);el.appendChild(node);finish(el,'hydrated');}
catch(_e){fail(el,src?'This section could not be loaded.':'This section is unavailable right now.');}}
const islands=document.querySelectorAll('mj-page-island[data-island-lazy="intersection"]');
if('IntersectionObserver' in window){const io=new IntersectionObserver((entries)=>{for(const e of entries){if(e.isIntersecting){io.unobserve(e.target);hydrate(e.target);}}},{rootMargin:'200px'});islands.forEach((el)=>io.observe(el));}else{islands.forEach(hydrate);}
if(bd){document.addEventListener('click',(ev)=>{const t=ev.target instanceof Element?ev.target.closest('[data-mj-cta]'):null;if(t){send('Page CTA',{Label:t.getAttribute('data-mj-cta')});}});
let started=false;document.addEventListener('focusin',(ev)=>{if(started)return;const f=ev.target instanceof Element?ev.target.closest('mj-page-island[data-island-kind="form"]'):null;if(f){started=true;send('Form Start',{IslandID:f.dataset.islandId});}});
const forwardIslandEvent=(ev,fallbackType)=>{if(internalBeaconEvents.has(ev))return;const island=ev.target instanceof Element?ev.target.closest('mj-page-island'):null;if(!island)return;const raw=ev.detail&&typeof ev.detail==='object'&&!Array.isArray(ev.detail)?ev.detail:{};const explicit=typeof raw.EventType==='string'?raw.EventType:(typeof raw.eventType==='string'?raw.eventType:null);const resolved=fallbackType||explicit||island.dataset.islandConversionEvent||'Widget Open';const props={...raw};delete props.EventType;delete props.eventType;emitFromIsland(island,resolved,props);};
document.addEventListener('mj-page-form-submit',(ev)=>forwardIslandEvent(ev,'Form Submit'));
document.addEventListener('mj-page-checkout-start',(ev)=>forwardIslandEvent(ev,'Checkout Start'));
document.addEventListener('mj-page-checkout-complete',(ev)=>forwardIslandEvent(ev,'Checkout Complete'));
document.addEventListener('mj-page-widget-event',(ev)=>forwardIslandEvent(ev,null));}`;

/** Beacon emission settings (the caller decides consent). */
export interface PageBeaconOptions {
    /** Emit `<mj-pages-beacon>` only when true AND `Consented` is true. */
    Enabled: boolean;
    /** True when the visitor's consent mode allows analytics beacons. */
    Consented: boolean;
    /** Same-origin or allowlisted endpoint that receives beacon POSTs. */
    Endpoint: string;
    PageID: string;
    SessionID?: string | null;
    /** `MJ: Split Test Variants` ID of the assigned arm (control arms included). */
    VariantID?: string | null;
    /** `MJ: Split Tests` ID the visitor was assigned under. */
    SplitTestID?: string | null;
}

/** Open Graph / SEO metadata. */
export interface PageSeoOptions {
    CanonicalURL?: string | null;
    /** MJ `RobotsPolicy` (`'Index, Follow'`) or raw tokens (`'noindex, nofollow'`). */
    RobotsPolicy?: string | null;
    OGImageURL?: string | null;
    OGType?: string | null;
    SiteName?: string | null;
    FaviconURL?: string | null;
    /** BCP-47 language tag for `<html lang>` (default `en`). */
    Lang?: string | null;
}

/** Input to {@link RenderPageDocument}. */
export interface RenderPageDocumentInput extends RenderPageBodyOptions {
    /** Static hash mode falls back to a fresh nonce for islands or a consented beacon. */
    CspMode?: 'nonce' | 'hash';
    Spec: IPageSpec;
    /** Fallback document title (variant `Title` overrides win). */
    Title: string;
    MetaDescription?: string | null;
    /**
     * Split-test variant key assigned BEFORE rendering (null/undefined → no split test). The key is
     * reported as `AssignedVariantKey` and stamped on the beacon even when the spec has no
     * `VariantOverrides` entry for it (e.g. the control arm `A`), so control traffic is attributed.
     */
    VariantKey?: string | null;
    /** Per-request nonce; generated when omitted. */
    Nonce?: string;
    /** BrandKit input or an already compiled result. */
    Brand?: CompileBrandKitCssInput | CompiledBrandKitCss | null;
    Seo?: PageSeoOptions;
    Beacon?: PageBeaconOptions | null;
    /** `frame-ancestors` sources for the CSP (default `'none'`). */
    FrameAncestors?: readonly string[];
    /** Page identity stamped on `<body data-page-id>` for client tooling. */
    PageID?: string | null;
}

/** Capabilities used by visible public artifact blocks. */
export interface ArtifactRenderFlags {
    HasArtifactEmbeds: boolean;
    HasSlideArtifactEmbeds: boolean;
    HasMediaArtifactEmbeds: boolean;
}

export interface RenderedPageDocument extends ArtifactRenderFlags {
    CspMode: 'nonce' | 'hash';
    InlineStyleTexts: string[];
    /** Executable inline scripts only. JSON-LD is inert. */
    InlineScriptTexts: string[];
    Html: string;
    Nonce: string;
    /** Strict CSP matching the returned HTML. */
    ContentSecurityPolicy: string;
    Title: string;
    /** The variant key whose `VariantOverrides` entry was merged (null when the base layout rendered). */
    AppliedVariantKey: string | null;
    /** The split-test variant key the visitor was assigned (valid input key), whether or not an override matched. */
    AssignedVariantKey: string | null;
    /** Island kinds present on the page. */
    Islands: IslandKind[];
    Brand: CompiledBrandKitCss;
}

/** Options for {@link RenderPageBody}. */
export interface RenderPageBodyOptions extends Pick<BlockRenderContext, 'ArtifactModels' | 'ExplorerBaseUrl'> {
    Registry?: BlockRegistry;
    AllowedIslandOrigins?: readonly string[];
}

/** Renders a (sanitized) block list into HTML; hidden blocks are skipped; island kinds are reported. */
export function RenderPageBody(blocks: IPageBlock[], options: RenderPageBodyOptions = {}): ArtifactRenderFlags & { Html: string; Islands: IslandKind[] } {
    const flags = { HasArtifactEmbeds: false, HasSlideArtifactEmbeds: false, HasMediaArtifactEmbeds: false };
    const registry = options.Registry ?? BlockRegistry.Default;
    const origins = NormalizeCspOrigins(options.AllowedIslandOrigins);
    const islands = new Set<IslandKind>();
    const renderList = (list: IPageBlock[]): string => list.filter((b) => b.Hidden !== true).map(renderOne).join('');
    const renderOne = (block: IPageBlock): string => {
        const definition = registry.Get(block.Type);
        if (!definition) {
            return '';
        }
        if (definition.Island) {
            islands.add(definition.Island);
        }
        const context: BlockRenderContext = {
            ArtifactModels: options.ArtifactModels,
            ExplorerBaseUrl: options.ExplorerBaseUrl,
            ReportArtifact: result => {
                flags.HasArtifactEmbeds = true;
                flags.HasSlideArtifactEmbeds ||= result.HasSlides;
                flags.HasMediaArtifactEmbeds ||= result.HasMedia;
            },
            Block: block,
            Props: block.Props,
            RenderChildren: () => (definition.AcceptsChildren && block.Children ? renderList(block.Children) : ''),
            AllowedIslandOrigins: origins,
            RenderIsland: (input) => RenderIslandMarkup(input, origins),
        };
        return definition.Render(context);
    };
    return { Html: renderList(blocks), Islands: Array.from(islands), ...flags };
}

/** Converts `'Index, Follow'` (MJ RobotsPolicy) or raw tokens into a safe robots directive. */
export function NormalizeRobotsDirective(policy: string | null | undefined): string {
    const tokens = (policy ?? 'index, follow').toLowerCase().split(/[\s,]+/).filter((t) => ROBOTS_TOKENS.has(t));
    return tokens.length > 0 ? tokens.join(', ') : 'index, follow';
}

function isCompiled(brand: CompileBrandKitCssInput | CompiledBrandKitCss): brand is CompiledBrandKitCss {
    return 'CssText' in brand && 'Variables' in brand;
}

function buildHead(input: RenderPageDocumentInput, title: string, description: string | null, nonce: string, css: string, spec: IPageSpec): string {
    const nonceAttr = nonce ? ` nonce="${EscapeAttribute(nonce)}"` : '';
    const seo = input.Seo ?? {};
    const canonical = SanitizeUrl(seo.CanonicalURL ?? null, { AllowContactSchemes: false });
    const ogImage = SanitizeUrl(seo.OGImageURL ?? null, { AllowContactSchemes: false });
    const favicon = SanitizeUrl(seo.FaviconURL ?? null, { AllowContactSchemes: false, AllowDataImages: true });
    const ogType = seo.OGType && /^[a-z.:_-]{1,40}$/.test(seo.OGType) ? seo.OGType : 'website';
    const parts = [
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<title>${EscapeHtml(title)}</title>`,
        description ? `<meta name="description" content="${EscapeAttribute(description)}">` : '',
        `<meta name="robots" content="${EscapeAttribute(NormalizeRobotsDirective(seo.RobotsPolicy))}">`,
        canonical ? `<link rel="canonical" href="${EscapeAttribute(canonical)}">` : '',
        `<link rel="icon" href="${EscapeAttribute(favicon ?? 'data:,')}">`,
        `<meta property="og:title" content="${EscapeAttribute(title)}">`,
        description ? `<meta property="og:description" content="${EscapeAttribute(description)}">` : '',
        `<meta property="og:type" content="${EscapeAttribute(ogType)}">`,
        canonical ? `<meta property="og:url" content="${EscapeAttribute(canonical)}">` : '',
        ogImage ? `<meta property="og:image" content="${EscapeAttribute(ogImage)}">` : '',
        seo.SiteName ? `<meta property="og:site_name" content="${EscapeAttribute(seo.SiteName)}">` : '',
        `<style${nonceAttr}>${css}</style>`,
        ...(spec.StructuredData ?? []).map((item) => `<script type="application/ld+json"${nonceAttr}>${SerializeJsonForScript(item)}</script>`),
    ];
    return parts.filter((p) => p.length > 0).join('\n');
}

function buildBeacon(beacon: PageBeaconOptions | null | undefined, variantKey: string | null): string {
    if (!beacon || !beacon.Enabled || !beacon.Consented) {
        return '';
    }
    const endpoint = SanitizeUrl(beacon.Endpoint, { AllowContactSchemes: false });
    if (!endpoint) {
        return '';
    }
    const attrs = [`data-endpoint="${EscapeAttribute(endpoint)}"`, `data-page-id="${EscapeAttribute(beacon.PageID)}"`];
    if (variantKey) attrs.push(`data-variant-key="${EscapeAttribute(variantKey)}"`);
    if (beacon.VariantID) attrs.push(`data-variant-id="${EscapeAttribute(beacon.VariantID)}"`);
    if (beacon.SplitTestID) attrs.push(`data-split-test-id="${EscapeAttribute(beacon.SplitTestID)}"`);
    if (beacon.SessionID) attrs.push(`data-session-id="${EscapeAttribute(beacon.SessionID)}"`);
    return `<mj-pages-beacon ${attrs.join(' ')}></mj-pages-beacon>`;
}

/**
 * Renders a complete HTML5 document for one visitor. The spec is sanitized, the assigned variant
 * is applied before any HTML is produced, and the returned CSP matches the exact inline assets.
 */
export function RenderPageDocument(input: RenderPageDocumentInput): RenderedPageDocument {
    const registry = input.Registry ?? BlockRegistry.Default;
    const sanitized = SanitizePageSpec(input.Spec, { Registry: registry });
    const assignedVariantKey = IsValidVariantKey(input.VariantKey) ? input.VariantKey : null;
    const applied = ApplyVariantOverrides(sanitized, assignedVariantKey, registry);
    const brandInput = input.Brand ?? {};
    const brand = isCompiled(brandInput)
        ? brandInput
        : CompileBrandKitCssVariables({ ...brandInput, ThemeTokenOverrides: { ...(brandInput.ThemeTokenOverrides ?? {}), ...(applied.Spec.ThemeTokenOverrides ?? {}) } });
    const title = (applied.Title ?? input.Title ?? '').trim() || 'Untitled page';
    const description = (applied.MetaDescription ?? input.MetaDescription ?? '').trim() || null;
    const body = RenderPageBody(applied.Spec.Blocks, input);
    const beacon = buildBeacon(input.Beacon, assignedVariantKey);
    const needsBootstrap = body.Islands.length > 0 || beacon.length > 0;
    const mode = input.CspMode === 'hash' && !needsBootstrap ? 'hash' : 'nonce';
    const nonce = mode === 'hash' ? '' : IsValidCspNonce(input.Nonce) ? input.Nonce : GenerateCspNonce();
    const css = `${brand.CssText}\n${PAGE_BASE_CSS}`.replace(/\r\n?/g, '\n');
    const scripts = needsBootstrap ? [PAGE_ISLAND_BOOTSTRAP_SCRIPT] : [];
    const bootstrap = needsBootstrap ? `<script type="module" nonce="${EscapeAttribute(nonce)}" data-mj-pages-bootstrap>${PAGE_ISLAND_BOOTSTRAP_SCRIPT}</script>` : '';
    const head = buildHead(input, title, description, nonce, css, applied.Spec);
    const html = assembleDocument(input, applied.Spec, assignedVariantKey, head, body.Html, beacon, bootstrap);
    return {
        Html: html,
        Nonce: nonce,
        CspMode: mode,
        InlineStyleTexts: [css],
        InlineScriptTexts: scripts,
        HasArtifactEmbeds: body.HasArtifactEmbeds,
        HasSlideArtifactEmbeds: body.HasSlideArtifactEmbeds,
        HasMediaArtifactEmbeds: body.HasMediaArtifactEmbeds,
        ContentSecurityPolicy: BuildPageCspHeader({
            Nonce: nonce, CspMode: mode, FrameAncestors: input.FrameAncestors,
            AllowedIslandOrigins: input.AllowedIslandOrigins, AllowSameOriginFrames: body.Islands.length > 0,
            AllowMediaSelf: body.HasMediaArtifactEmbeds, AllowInlineStyleAttr: body.HasSlideArtifactEmbeds,
            StyleHashes: mode === 'hash' ? [Sha256Base64(css)] : undefined,
            ScriptHashes: mode === 'hash' ? scripts.map(Sha256Base64) : undefined
        }),
        Title: title,
        AppliedVariantKey: applied.AppliedVariantKey,
        AssignedVariantKey: assignedVariantKey,
        Islands: body.Islands,
        Brand: brand,
    };
}

function assembleDocument(input: RenderPageDocumentInput, spec: IPageSpec, assignedVariantKey: string | null,
    head: string, bodyHtml: string, beacon: string, bootstrap: string): string {
    const lang = input.Seo?.Lang && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(input.Seo.Lang) ? input.Seo.Lang : 'en';
    const layout = spec.Layout ?? 'single-column';
    const bodyAttrs = [`class="mjp-page mjp-layout-${EscapeAttribute(layout)}"`];
    if (input.PageID) bodyAttrs.push(`data-page-id="${EscapeAttribute(input.PageID)}"`);
    if (assignedVariantKey) bodyAttrs.push(`data-variant-key="${EscapeAttribute(assignedVariantKey)}"`);
    return [
        '<!DOCTYPE html>',
        `<html lang="${EscapeAttribute(lang)}">`,
        `<head>\n${head}\n</head>`,
        `<body ${bodyAttrs.join(' ')}>`,
        '<a class="mjp-skip" href="#mjp-main">Skip to content</a>',
        `<main id="mjp-main">${bodyHtml}</main>`,
        beacon,
        bootstrap,
        '</body>',
        '</html>',
    ].filter((p) => p.length > 0).join('\n');
}
