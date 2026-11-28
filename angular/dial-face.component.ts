/**
 * <dial-face> for Angular (standalone component, Angular 16+).
 *
 *   <dial-face [state]="uploadState" [inverted]="false" size="96px" />
 *
 * Copy engine/dial-face.ts and data/dial-face-data.json into your app and fix
 * the two import paths below. Needs "resolveJsonModule": true in tsconfig.
 */
import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Input,
  NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild,
} from '@angular/core';
import { DialFace, DialFaceData, DialFaceId } from '../engine/dial-face';
import data from '../data/dial-face-data.json';

@Component({
  selector: 'dial-face',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg #svg role="img" [attr.aria-label]="label || state" [style.width]="size" [style.height]="size"></svg>`,
  styles: [`:host { display: inline-block; line-height: 0; } svg { display: block; overflow: visible; }`],
})
export class DialFaceComponent implements AfterViewInit, OnChanges, OnDestroy {
  /** Expression or UI state to show. Changing it morphs. */
  @Input() state: DialFaceId = 'happy';
  /** Blue tile with orange features. */
  @Input() inverted = false;
  /** Any CSS size. The tile leaves room around itself for its bounce. */
  @Input() size = '120px';
  /** Accessible name. Defaults to the state id; set it to real text such as "Upload failed". */
  @Input() label = '';

  @ViewChild('svg', { static: true }) private svgRef!: ElementRef<SVGSVGElement>;
  private face?: DialFace;

  constructor(private zone: NgZone) {}

  ngAfterViewInit(): void {
    // The engine runs its own requestAnimationFrame loop. Keep it outside
    // Angular's zone so it doesn't trigger change detection 60 times a second.
    this.zone.runOutsideAngular(() => {
      this.face = new DialFace(this.svgRef.nativeElement, data as DialFaceData, {
        initial: this.state,
        inverted: this.inverted,
      });
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.face) return;
    if (changes['state']) this.zone.runOutsideAngular(() => this.face!.setState(this.state));
    if (changes['inverted']) this.face.setInverted(this.inverted);
  }

  ngOnDestroy(): void {
    this.face?.destroy();
  }
}
