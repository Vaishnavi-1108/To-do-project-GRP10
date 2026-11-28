import { Component, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule, NgForm } from '@angular/forms';
import {
  AdminNotification,
  Api,
  NotificationTargetType,
  User,
  UserNotification
} from '../services/api';

export function formatNotificationTarget(
  targetType: NotificationTargetType,
  targetGroup: string | null,
  targetUserName?: string | null
) {
  if (targetType === 'all') return 'All users';
  if (targetType === 'group') return targetGroup ? `Group: ${targetGroup}` : 'Group';
  return targetUserName ? `User: ${targetUserName}` : 'Direct message';
}

@Component({
  selector: 'app-user-notifications',
  standalone: true,
  imports: [DatePipe],
  template: `
    @if (open) {
      <section class="notifications-panel" aria-label="Notifications">
        <div class="section-header">
          <div>
            <h2>Notifications</h2>
            <p class="section-sub">{{unreadCount}} unread of {{notifications.length}}</p>
          </div>
          <div class="actions">
            @if (unreadCount > 0) {
              <button type="button" [disabled]="loading" (click)="markAllRead.emit()">Mark all as read</button>
            }
            <button type="button" (click)="close.emit()">Close</button>
          </div>
        </div>
        @if (error) { <p role="alert">{{error}}</p> }
        @if (loading) {
          <p class="section-sub">Loading notifications…</p>
        } @else {
          @for (n of notifications; track n.id) {
            <article class="notification-item" [class.unread]="!n.is_read">
              <div class="notification-content">
                <div class="notification-top">
                  <button type="button" class="notification-trigger" (click)="markRead.emit(n)">
                    <strong>{{n.title}}</strong>
                    @if (!n.is_read) { <span class="badge">New</span> }
                  </button>
                  <span class="group-pill">{{targetLabel(n.target_type, n.target_group)}}</span>
                </div>
                <p>{{n.message}}</p>
                <div class="task-meta">
                  <span>From {{n.sender_name}}</span>
                  <time [attr.datetime]="n.created_at">{{n.created_at | date:'medium'}}</time>
                  <span>{{n.is_read ? 'Read' : 'Unread'}}</span>
                </div>
              </div>
              @if (!n.is_read) {
                <div class="actions">
                  <button type="button" (click)="markRead.emit(n)">Mark as read</button>
                </div>
              }
            </article>
          } @empty {
            <div class="empty-list"><p>No notifications yet.</p></div>
          }
        }
      </section>
    }
  `
})
export class UserNotificationsComponent {
  @Input() open = false;
  @Input() notifications: UserNotification[] = [];
  @Input() unreadCount = 0;
  @Input() loading = false;
  @Input() error = '';
  @Output() close = new EventEmitter<void>();
  @Output() markRead = new EventEmitter<UserNotification>();
  @Output() markAllRead = new EventEmitter<void>();

  targetLabel(targetType: NotificationTargetType, targetGroup: string | null) {
    return formatNotificationTarget(targetType, targetGroup);
  }
}

@Component({
  selector: 'app-admin-notifications',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <section class="admin-notifications" aria-label="Send notifications">
      <div class="admin-notifications-grid">
        <div>
          <h2>Send notification</h2>
          <p class="section-sub">Send announcements to all users, a specific group, or an individual user.</p>
          @if (error) { <p role="alert">{{error}}</p> }
          @if (notice) { <p role="status">{{notice}}</p> }
          <form #notifForm="ngForm" (ngSubmit)="send(notifForm)">
            <div class="row">
              <label>Audience
                <select name="targetType" [(ngModel)]="targetType" [disabled]="busy">
                  <option value="all">All users</option>
                  <option value="group">Specific group</option>
                  <option value="user">Individual user</option>
                </select>
              </label>
              @if (targetType === 'group') {
                <label>Group
                  @if (groups.length > 0) {
                    <select name="targetGroup" [(ngModel)]="targetGroup" [disabled]="busy" required>
                      @for (g of groups; track g) {
                        <option [value]="g">{{g}}</option>
                      }
                    </select>
                  } @else {
                    <input name="targetGroup" [(ngModel)]="targetGroup" placeholder="e.g. GRP 10" maxlength="50" [disabled]="busy" required>
                  }
                </label>
              }
              @if (targetType === 'user') {
                <label>Recipient user
                  <select name="targetUserId" [(ngModel)]="targetUserId" [disabled]="busy" required>
                    <option [ngValue]="null">Select a user…</option>
                    @for (u of users; track u.id) {
                      <option [ngValue]="u.id">{{u.name}} ({{u.email}})@if (u.group_name) { · {{u.group_name}} }</option>
                    }
                  </select>
                </label>
              }
            </div>
            <label>Title
              <input name="title" required maxlength="150" [(ngModel)]="title" [disabled]="busy" placeholder="Notification title">
            </label>
            <label>Message
              <textarea name="message" required maxlength="2000" [(ngModel)]="message" [disabled]="busy" placeholder="Write the announcement message…"></textarea>
            </label>
            <div class="actions">
              <button class="primary" [disabled]="busy || !title.trim() || !message.trim()">
                {{busy ? 'Sending…' : 'Send notification'}}
              </button>
            </div>
          </form>
        </div>

        <div>
          <h2>Sent notifications</h2>
          @for (item of sentNotifications; track item.id) {
            <article class="sent-notif-item">
              <div>
                <div class="notification-top">
                  <strong>{{item.title}}</strong>
                  <span class="group-pill">{{targetLabel(item.target_type, item.target_group, item.target_user_name)}}</span>
                </div>
                <p>{{item.message}}</p>
                <div class="task-meta">
                  <span>Sent by {{item.sender_name}}</span>
                  <time [attr.datetime]="item.created_at">{{item.created_at | date:'medium'}}</time>
                </div>
              </div>
            </article>
          } @empty {
            <div class="empty-list"><p>No notifications sent yet.</p></div>
          }
        </div>
      </div>
    </section>
  `
})
export class AdminNotificationsComponent implements OnChanges {
  private api = inject(Api);

  @Input() groups: string[] = [];
  @Input() users: User[] = [];
  @Input() sentNotifications: AdminNotification[] = [];
  @Output() sent = new EventEmitter<AdminNotification[]>();
  @Output() unauthorized = new EventEmitter<void>();

  title = '';
  message = '';
  targetType: NotificationTargetType = 'all';
  targetGroup = '';
  targetUserId: number | null = null;
  busy = false;
  notice = '';
  error = '';

  ngOnChanges() {
    if (this.groups.length > 0 && !this.groups.includes(this.targetGroup)) {
      this.targetGroup = this.groups[0];
    }
  }

  targetLabel(targetType: NotificationTargetType, targetGroup: string | null, targetUserName?: string | null) {
    return formatNotificationTarget(targetType, targetGroup, targetUserName);
  }

  async send(form: NgForm) {
    if (this.busy) return;
    const title = this.title.trim();
    const message = this.message.trim();
    this.error = '';
    this.notice = '';

    if (!title || !message) {
      this.error = 'Enter both a notification title and message.';
      return;
    }
    if (this.targetType === 'group' && !this.targetGroup.trim()) {
      this.error = 'Select a group to notify.';
      return;
    }
    if (this.targetType === 'user' && !this.targetUserId) {
      this.error = 'Select a user to notify.';
      return;
    }

    this.busy = true;
    try {
      await this.api.sendNotification({
        title,
        message,
        target_type: this.targetType,
        target_group: this.targetType === 'group' ? this.targetGroup.trim() : null,
        target_user_id: this.targetType === 'user' ? this.targetUserId : null
      });
      this.title = '';
      this.message = '';
      form.resetForm({
        targetType: this.targetType,
        targetGroup: this.targetGroup,
        targetUserId: this.targetUserId,
        title: '',
        message: ''
      });
      const updated = await this.api.adminNotifications();
      this.sent.emit(updated);
      this.notice = 'Notification sent successfully.';
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        this.unauthorized.emit();
      }
      this.error = err instanceof HttpErrorResponse
        ? (err.error?.message || 'Failed to send notification.')
        : 'Failed to send notification.';
    } finally {
      this.busy = false;
    }
  }
}
