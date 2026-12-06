import { html } from "lit";
import { repeat } from "lit/directives/repeat.js";
import {
  SETTINGS_HELP_ARTICLES,
  type SettingsHelpArticle,
} from "../projections/settings-help-content";
import {
  helpSearchTerms,
  searchSettingsHelp,
} from "../projections/settings-help-search";
import { LightDomElement } from "./light-dom-element";

export class HelpPageElement extends LightDomElement {
  static override properties = {
    query: { state: true },
    category: { state: true },
  };
  private query = "";
  private category = "";

  protected override render() {
    const articles = searchSettingsHelp(this.query, this.category);
    const categories = [
      ...new Set(SETTINGS_HELP_ARTICLES.map((article) => article.category)),
    ];
    return html`<section
      class="workspace-section help-page"
      aria-label="设置选项帮助"
    >
      <div class="section-heading">
        <div>
          <h3>设置说明与均衡逻辑</h3>
          <span>讲清选项用途、相互关系和公平取舍；展开可看例子。</span>
        </div>
      </div>
      <div class="help-filters">
        <label class="form-label"
          >搜索设置说明
          <input
            class="form-control"
            type="search"
            aria-label="搜索设置说明"
            placeholder="例如：怎么均衡、休息多久、冷却、早点下班"
            .value=${this.query}
            @input=${(event: Event) => {
              this.query = (event.currentTarget as HTMLInputElement).value;
            }}
          />
        </label>
        <label class="form-label"
          >说明分类
          <select
            class="form-select"
            aria-label="说明分类"
            .value=${this.category}
            @change=${(event: Event) => {
              this.category = (event.currentTarget as HTMLSelectElement).value;
            }}
          >
            <option value="">全部分类</option>
            ${categories.map((category) => html`<option value=${category} ?selected=${category === this.category}>${category}</option>`)}
          </select>
        </label>
      </div>
      <p class="small text-secondary" role="status" aria-live="polite">
        找到 ${articles.length} 项说明，共 ${SETTINGS_HELP_ARTICLES.length}
        项。例子中的数值用于解释，不代表当前设置。
      </p>
      ${
        articles.length
          ? html`<div class="help-articles">
              ${repeat(
                articles,
                (article) => article.id,
                (article) => this.article(article)
              )}
            </div>`
          : html`<div class="empty-state">
              <p>没有找到相关说明，请缩短关键词或更换分类。</p>
              <button
                class="btn btn-outline-secondary"
                type="button"
                data-help-reset
                @click=${() => {
                  this.query = "";
                  this.category = "";
                }}
              >
                清除搜索和分类
              </button>
            </div>`
      }
    </section>`;
  }

  private article(article: SettingsHelpArticle) {
    return html`<details
      class="help-article"
      data-help-id=${article.id}
      data-help-category=${article.category}
    >
      <summary>
        <span
          ><strong>${this.highlight(article.title)}</strong
          ><small>${article.category}</small></span
        ><i class="bi bi-chevron-down" aria-hidden="true"></i>
      </summary>
      <div class="help-article-body">
        <p class="help-location">
          设置位置：${this.highlight(article.location)}
        </p>
        <dl>
          <dt>管什么</dt>
          <dd>${this.highlight(article.purpose)}</dd>
          <dt>调整影响</dt>
          <dd>${this.highlight(article.effect)}</dd>
          <dt>举个例子</dt>
          <dd class="help-example">${this.highlight(article.example)}</dd>
          <dt>注意事项</dt>
          <dd>${this.highlight(article.caution)}</dd>
        </dl>
      </div>
    </details>`;
  }

  private highlight(text: string) {
    const terms = helpSearchTerms(this.query).sort(
      (a, b) => b.length - a.length
    );
    if (!terms.length) return text;
    const pattern = new RegExp(
      `(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
      "gi"
    );
    return text
      .split(pattern)
      .map((part, index) => (index % 2 ? html`<mark>${part}</mark>` : part));
  }
}

customElements.define("autoschedule-help-page", HelpPageElement);
