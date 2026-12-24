import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { DialogHostComponent } from '@attome/base/dialog';
import { StepUpPromptComponent } from '@attome/base/step-up';
import { UpdateReadyComponent } from './components/update-ready/update-ready.component';
import { DeviceLockComponent } from './components/device-lock/device-lock.component';

@Component({
  selector:   'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [RouterOutlet, DialogHostComponent, StepUpPromptComponent, UpdateReadyComponent, DeviceLockComponent],
  template:   `<router-outlet /><base-dialog-host /><base-step-up-prompt /><app-update-ready /><app-device-lock />`,
})
export class AppComponent {}
