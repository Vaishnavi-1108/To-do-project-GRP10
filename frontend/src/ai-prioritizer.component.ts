import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { AiPriorityItem, AiPrioritizerResponse, AiProvider, Api, Task } from '../services/api';

@Component({
  selector: 'app-ai-prioritizer',
  standalone: true,
  template: `
    <section class="ai-prioritizer" aria-label="AI Smart Prioritizer">
      <div class="section-header">
        <div>
          <h2>AI Smart Prioritizer</h2>
          <p class="section-sub">
            Analyze your {{pendingTasks.length}} pending task{{pendingTasks.length === 1 ? '' : 's'}}
            (completed tasks excluded) and compare Gemini vs Grok rankings. Priorities only change if you choose Apply.
          </p>
        </div>
        <div class="actions">
          <button type="button" class="primary" [disabled]="loading.gemini || pendingTasks.length === 0" (click)="run('gemini')">
            {{loading.gemini ? 'Analyzing with Gemini…' : 'Generate with Gemini'}}
          </button>
          <button type="button" class="primary grok-btn" [disabled]="loading.grok || pendingTasks.length === 0" (click)="run('grok')">
            {{loading.grok ? 'Analyzing with Grok…' : 'Generate with Groq'}}
          </button>
        </div>
      </div>

      @if (pendingTasks.length === 0) {
        <p class="section-sub ai-empty-note">Add at least one pending task to generate AI priority suggestions.</p>
      }

      @if (hasActivity) {
        <div class="ai-results-grid">
          @for (provider of providers; track provider) {
            @if (loading[provider] || errors[provider] || results[provider]) {
              <div class="ai-card">
                <div class="ai-card-header">
                  <div>
                    <strong>{{provider === 'gemini' ? 'Google Gemini' : 'xAI Grok'}}</strong>
                    @if (results[provider]; as res) {
                      <span class="group-pill">{{res.model}}</span>
                    }
                  </div>
                  @if (results[provider]; as res) {
                    <span class="elapsed-pill">{{res.elapsedMs}} ms</span>
                  }
                </div>

                @if (loading[provider]) {
                  <p class="section-sub">Analyzing your pending tasks with {{provider === 'gemini' ? 'Gemini' : 'Grok'}}…</p>
                } @else if (errors[provider]) {
                  <p role="alert">{{errors[provider]}}</p>
                } @else if (results[provider]; as res) {
                  <ol class="ai-ranked-list">
                    @for (item of res.result; track item.taskId) {
                      <li>
                        <div class="ai-item-top">
                          <span class="ai-rank">#{{item.rank}}</span>
                          <strong class="ai-task-title">{{item.taskTitle}}</strong>
                          <span class="priority-pill" [attr.data-suggested]="item.suggestedPriority.toLowerCase()">
                            Suggested: {{item.suggestedPriority}}
                          </span>
                        </div>
                        <p class="ai-reason">{{item.reason}}</p>
                        <div class="ai-item-foot">
                          <small>Current priority: {{item.currentPriority}}@if (item.dueDate) { · Due {{item.dueDate}} }</small>
                          @if (item.suggestedPriority.toLowerCase() !== item.currentPriority) {
                            <button type="button" class="text-button apply-priority-btn"
                              [disabled]="busy || applyingTaskId === item.taskId" (click)="applyPriority(item)">
                              {{applyingTaskId === item.taskId ? 'Applying…' : 'Apply ' + item.suggestedPriority}}
                            </button>
                          }
                        </div>
                      </li>
                    }
                  </ol>
                }
              </div>
            }
          }
        </div>
      }
    </section>
  `
})
export class AiPrioritizerComponent {
  private api = inject(Api);

  @Input({ required: true }) pendingTasks: Task[] = [];
  @Input() busy = false;
  @Output() priorityApplied = new EventEmitter<string>();
  @Output() unauthorized = new EventEmitter<void>();

  readonly providers: AiProvider[] = ['gemini', 'grok'];
  loading: Record<AiProvider, boolean> = { gemini: false, grok: false };
  errors: Record<AiProvider, string> = { gemini: '', grok: '' };
  results: Record<AiProvider, AiPrioritizerResponse | null> = { gemini: null, grok: null };
  applyingTaskId?: number;

  get hasActivity() {
    return this.loading.gemini || this.loading.grok
      || Boolean(this.errors.gemini || this.errors.grok || this.results.gemini || this.results.grok);
  }

  private extractError(err: unknown, fallback: string) {
    if (err instanceof HttpErrorResponse) {
      return err.error?.message || fallback;
    }
    return err instanceof Error ? err.message : fallback;
  }

  async run(provider: AiProvider) {
    if (this.loading[provider]) return;
    if (this.pendingTasks.length === 0) {
      this.errors[provider] = 'Add at least one pending task to use AI Smart Prioritizer.';
      return;
    }
    this.loading[provider] = true;
    this.errors[provider] = '';
    try {
      this.results[provider] = await this.api.prioritizeTasks(provider, this.pendingTasks);
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        this.unauthorized.emit();
      }
      this.errors[provider] = this.extractError(
        err,
        `Failed to generate prioritization with ${provider === 'gemini' ? 'Gemini' : 'Grok'}.`
      );
    } finally {
      this.loading[provider] = false;
    }
  }

  async applyPriority(item: AiPriorityItem) {
    const nextPriority = item.suggestedPriority.toLowerCase() as Task['priority'];
    this.applyingTaskId = item.taskId;
    try {
      await this.api.setTaskPriority(item.taskId, nextPriority);
      for (const provider of this.providers) {
        const res = this.results[provider];
        if (!res) continue;
        res.result = res.result.map(entry =>
          entry.taskId === item.taskId ? { ...entry, currentPriority: nextPriority } : entry
        );
      }
      this.priorityApplied.emit(`Updated priority for “${item.taskTitle}” to ${item.suggestedPriority}.`);
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        this.unauthorized.emit();
      }
      for (const provider of this.providers) {
        if (this.results[provider]) {
          this.errors[provider] = this.extractError(err, 'Could not update task priority.');
        }
      }
    } finally {
      this.applyingTaskId = undefined;
    }
  }
}
