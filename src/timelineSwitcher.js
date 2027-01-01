/*
    This file is part of CoverflowAltTab.

    CoverflowAltTab is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    CoverflowAltTab is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with CoverflowAltTab.  If not, see <http://www.gnu.org/licenses/>.
*/

/* CoverflowAltTab::TimelineSwitcher:
 *
 * Extends CoverflowAltTab::Switcher, switching tabs using a timeline
 */

import {Switcher} from  './switcher.js';
import {Preview, Placement} from './preview.js'

const ALPHA = 1.0;
const DEGREES_TO_RADIANS = Math.PI / 180;
let PREVIEW_OFFSET_X;
let PREVIEW_OFFSET_Y;

export class TimelineSwitcher extends Switcher {
    constructor(...args) {
        super(...args);
        const angleRadians = this._settings.timeline_preview_angle * DEGREES_TO_RADIANS;
        PREVIEW_OFFSET_X = this._settings.timeline_preview_distance * Math.cos(angleRadians);
        PREVIEW_OFFSET_Y = this._settings.timeline_preview_distance * Math.sin(angleRadians);
    }

    _createPreviews() {
        let monitor = this._updateActiveMonitor();
        let currentWorkspace = this._manager.workspace_manager.get_active_workspace();

        this._previewsCenterPosition = {
            x: this.actor.width / 2 /*- this._settings.preview_to_monitor_ratio * this.actor.width / 2*/,
            y: this.actor.height / 2 /*- this._settings.preview_to_monitor_ratio * this.actor.height / 2 */ + this._settings.offset
        };

        for (let windowActor of global.get_window_actors()) {
            let metaWin = windowActor.get_meta_window();
            // Off-monitor clones can flash during the opening and closing
            // animations even when their original window actors stay visible.
            if (this._settings.switch_per_monitor
                && this._settings.isolate_current_monitor
                && metaWin.get_monitor() !== monitor.index) {
                continue;
            }

            let texture = windowActor.get_texture();
            let width, height;
            if (texture.get_size) {
                [width, height] = texture.get_size()
            } else {
                let _preferred_size_ok;
                [_preferred_size_ok, width, height] = texture.get_preferred_size();
            }
            let previewScale = this._settings.preview_to_monitor_ratio;
            let scale = 1.0;
            let previewWidth = this.actor.width * previewScale;
            let previewHeight = this.actor.height * previewScale;
            if (width > previewWidth || height > previewHeight)
                scale = Math.min(previewWidth / width, previewHeight / height);

            let preview = new Preview(metaWin, this, {
                opacity: ALPHA * (!metaWin.minimized && metaWin.get_workspace() === currentWorkspace || metaWin.is_on_all_workspaces()) ? 255: 0,
                source: texture.get_size ? texture : windowActor,
                reactive: true,
                name: metaWin.title,
                x: metaWin.minimized ? 0:
                    windowActor.x - monitor.x,
                y: metaWin.minimized ? 0:
                    windowActor.y - monitor.y,
                rotation_angle_y: 0,
                width: width,
                height: height,
                scale_x: metaWin.minimized ? 0 : 1,
                scale_y: metaWin.minimized ? 0 : 1,
                scale_z: metaWin.minimized ? 0 : 1,
            });

            preview.scale = scale;

            preview.target_x = this._previewsCenterPosition.x;
            preview.target_y = this._previewsCenterPosition.y;

            preview.set_pivot_point_placement(Placement.TOP_LEFT);

            if (this._windows.includes(metaWin)) {
                this._previews[this._windows.indexOf(metaWin)] = preview;
            }
            this._allPreviews.push(preview);
            this.previewActor.add_child(preview);

            preview.makeBottomLayer(this.previewActor);

        }
    }

    _previewNext() {
        this._setCurrentIndex((this._currentIndex + 1) % this._windows.length);
        this._updatePreviews(false, 1);
    }

    _previewPrevious() {
        this._setCurrentIndex((this._windows.length + this._currentIndex - 1) % this._windows.length);
        this._updatePreviews(false, -1);
    }

    _updatePreviews(reorder_only=false, direction=0) {
        if (this._previews === null || this._previews.length === 0)
            return;

        let animation_time = this._getRandomTime();

        if (this._previews.length === 1) {
            if (reorder_only) return;
            let preview = this._previews[0];
            this._manager.platform.tween(preview, {
                x: preview.target_x,
                y: preview.target_y,
                scale_x: preview.scale,
                scale_y: preview.scale,
                scale_z: preview.scale,
                time: animation_time / 2,
                transition: 'userChoice',
                rotation_angle_y: this._settings.timeline_preview_tilt_angle,
            });
            this._manager.platform.tween(preview, {
                opacity: ALPHA * 255,
                time: animation_time / 2,
                transition: this._inBoundsTransition,
                onComplete: () => {
                    preview.set_reactive(true);
                }
            });
            return;
        }

        if (this._allowsSwipeWrap()) {
            for (let i = Math.round(this._currentIndex); i < this._currentIndex + this._previews.length; i++) {
                const p = this._previews[i%this._previews.length]
                if (!p._entered) {
                    p.makeBottomLayer(this.previewActor);
                } else {
                    p.makeTopLayer(this.previewActor);
                }
            }
        } else {
            for (let i = 0; i < this._previews.length; i++) {
                const p = this._previews[i]
                p.makeTopLayer(this.previewActor);
                if (p._entered) {
                    p.makeTopLayer(this.previewActor);
                }
            }
        }
        if (reorder_only) return;

        for (let [i, preview] of this._previews.entries()) {
            animation_time = this._getRandomTime();
            const distance = (this._currentIndex > i) ? this._previews.length - this._currentIndex + i : i - this._currentIndex;
            const offset = this._settings.timeline_preview_scale_with_distance? Math.sqrt(distance) : distance;
            if (this._allowsSwipeWrap()) {
                if (distance === this._previews.length - 1 && direction > 0) {
                    animation_time = this._settings.animation_time;
                    preview.makeTopLayer(this.previewActor);
                    for (let p of this._previews) {
                        if (p._entered) {
                            p.makeTopLayer(this.previewActor);
                        }
                    }
                    this._raiseIcons();
                    let scale = this._getScaleAtDistance(preview, -1);
                    this._manager.platform.tween(preview, {
                        x: preview.target_x + 0.5 * PREVIEW_OFFSET_X,
                        y: preview.target_y + 0.5 * PREVIEW_OFFSET_Y,
                        time: animation_time / 2,
                        transition: this._inBoundsTransition,
                        rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                        onCompleteParams: [preview, distance, animation_time],
                        onComplete: this._onFadeForwardComplete,
                        onCompleteScope: this,
                    });
                    this._manager.platform.tween(preview, {
                        opacity: 0,
                        scale_x: scale,
                        scale_y: scale,
                        scale_z: scale,
                        time: animation_time / 2,
                        transition: this._inBoundsTransition,
                        onComplete: () => { preview.set_reactive(true); },
                    });
                } else if (distance === 0 && direction < 0) {
                    animation_time = this._settings.animation_time;
                    let scale = this._getScaleAtDistance(preview, this._previews.length);
                    const left_offset = this._settings.timeline_preview_scale_with_distance ? Math.sqrt(this._previews.length -0.5) : this._previews.length - 0.5;
                    let x = preview.target_x - left_offset * PREVIEW_OFFSET_X;
                    let y = preview.target_y - left_offset * PREVIEW_OFFSET_Y;
                    preview.makeBottomLayer(this.previewActor);
                    this._manager.platform.tween(preview, {
                        time: animation_time / 2,
                        x: x,
                        y: y,
                        transition: this._inBoundsTransition,
                        rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                        onCompleteParams: [preview, distance, animation_time],
                        onComplete: this._onFadeBackwardsComplete,
                        onCompleteScope: this,
                    });
                    this._manager.platform.tween(preview, {
                        time: animation_time / 2,
                        transition: this._inBoundsTransition,
                        scale_x: scale,
                        scale_y: scale,
                        opacity: 0,
                        onComplete: () => { preview.set_reactive(true); },
                    });
                } else if (distance >= this._previews.length - 1.0 && distance < this._previews.length - 0.5) {
                    animation_time = this._settings.animation_time;
                    let progress = (distance - (this._previews.length - 1.0)) / 0.5;
                    let x = preview.target_x - (PREVIEW_OFFSET_X * offset);
                    let y = preview.target_y - (PREVIEW_OFFSET_Y * offset);
                    let opacity = 255 * (1 - progress);
                    let scale = this._getScaleAtDistance(preview, distance);
                    this._manager.platform.tween(preview, {
                        x: x,
                        y: y,
                        time: this.gestureInProgress ? 0 : animation_time / 2,
                        transition: 'userChoice',
                        rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                    });
                    this._manager.platform.tween(preview, {
                        opacity: opacity,
                        scale_x: scale,
                        scale_y: scale,
                        scale_z: scale,
                        time: this.gestureInProgress ? 0 : animation_time / 2,
                        transition: this._inBoundsTransition,
                        onComplete: () => { preview.set_reactive(true); },
                    });
                } else if (distance >= this._previews.length - 0.5 && distance < this._previews.length) {
                    animation_time = this._settings.animation_time;
                    preview.makeTopLayer(this.previewActor);
                    for (let p of this._previews) {
                        if (p._entered) {
                            p.makeTopLayer(this.previewActor);
                        }
                    }
                    let progress = (distance - (this._previews.length - 0.5)) / 0.5;
                    let x = preview.target_x + 0.5 * PREVIEW_OFFSET_X - (0.5 * PREVIEW_OFFSET_X * progress);
                    let y = preview.target_y + 0.5 * PREVIEW_OFFSET_Y - (0.5 * PREVIEW_OFFSET_Y * progress);
                    let opacity = 255 * progress;
                    let scale = this._getScaleAtDistance(preview, progress - 1);
                    this._manager.platform.tween(preview, {
                        x: x,
                        y: y,
                        time: this.gestureInProgress ? 0 : animation_time / 2,
                        transition: 'userChoice',
                        rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                        onComplete: () => { preview.set_reactive(true); },
                    });
                    this._manager.platform.tween(preview, {
                        opacity: opacity,
                        scale_x: scale,
                        scale_y: scale,
                        scale_z: scale,
                        time: this.gestureInProgress ? 0 : animation_time / 2,
                        transition: this._inBoundsTransition,
                    });
                } else {
                    let scale = this._getScaleAtDistance(preview, distance);
                    let tweenparams = {
                        x: preview.target_x - offset * PREVIEW_OFFSET_X,
                        y: preview.target_y - offset * PREVIEW_OFFSET_Y,
                        time: this.gestureInProgress ? 0 : animation_time,
                        rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                        transition: 'userChoice',
                        onComplete: () => { preview.set_reactive(true); },
                    };
                    let opacitytweenparams = {
                        opacity: ALPHA * 255,
                        scale_x: scale,
                        scale_y: scale,
                        scale_z: scale,
                        time: this.gestureInProgress ? 0 : animation_time,
                        transition: this._inBoundsTransition,
                    };
                    this._manager.platform.tween(preview, tweenparams);
                    this._manager.platform.tween(preview, opacitytweenparams);
                }
            } else { // non-wrapping mode
                preview.makeTopLayer(this.previewActor);
                for (let p of this._previews) {
                    if (p._entered) {
                        p.makeTopLayer(this.previewActor);
                    }
                }
                let distance = this._currentIndex - i;
                let scale = this._getScaleAtDistance(preview, distance);
                let local_offset = distance;
                let tweenparams = {
                    x: preview.target_x - local_offset * PREVIEW_OFFSET_X,
                    y: preview.target_y - local_offset * PREVIEW_OFFSET_Y,
                    time: this.gestureInProgress ? 0 : animation_time,
                    rotation_angle_y: this._settings.timeline_preview_tilt_angle,
                    transition: 'userChoice',
                    onComplete: () => { preview.set_reactive(true); },
                };
                let opacity_start = 64;
                let opacity_end = ALPHA * 255;
                let progress = 1 - Math.min(1, Math.abs(distance));
                let opacity = opacity_start + (opacity_end - opacity_start) * progress;
                let opacitytweenparams = {
                    opacity: opacity,
                    scale_x: scale,
                    scale_y: scale,
                    scale_z: scale,
                    time: this.gestureInProgress ? 0 : animation_time,
                    transition: this._inBoundsTransition,
                };
                this._manager.platform.tween(preview, tweenparams);
                this._manager.platform.tween(preview, opacitytweenparams);
            }
        }
    }

    _onFadeBackwardsComplete(preview, distance, animation_time) {
        if (this._allowsSwipeWrap()) {
            preview.makeTopLayer(this.previewActor);
            for (let p of this._previews) {
                if (p._entered) {
                    p.makeTopLayer(this.previewActor);
                }
            }
            this._raiseIcons();
            preview.x = preview.target_x + 0.5 * PREVIEW_OFFSET_X;
            preview.y =  preview.target_y + 0.5 * PREVIEW_OFFSET_Y;
            let scale_start = this._getScaleAtDistance(preview, -1);
            preview.scale_x = scale_start;
            preview.scale_y = scale_start;
            preview.scale_z = scale_start;

            this._manager.platform.tween(preview, {
                x: preview.target_x,
                y: preview.target_y,
                time: animation_time / 2,
                transition: 'userChoice',
            });
            this._manager.platform.tween(preview, {
                opacity: ALPHA * 255,
                scale_x: preview.scale,
                scale_y: preview.scale,
                scale_z: preview.scale,
                time: animation_time / 2,
                transition: this._inBoundsTransition,
            });
        }
    }

    _onFadeForwardComplete(preview, distance, animation_time) {
        if (this._allowsSwipeWrap()) {
            preview.makeBottomLayer(this.previewActor);
            const start_offset = this._settings.timeline_preview_scale_with_distance ? Math.sqrt(distance + 0.5) : distance + 0.5;
            const end_offset = this._settings.timeline_preview_scale_with_distance ? Math.sqrt(distance) : distance;

            preview.x = preview.target_x - start_offset * PREVIEW_OFFSET_X;
            preview.y = preview.target_y - start_offset * PREVIEW_OFFSET_Y;
            let scale_start = this._getScaleAtDistance(preview, distance + 1);
            preview.scale_x = scale_start;
            preview.scale_y = scale_start;
            preview.scale_z = scale_start;
            this._manager.platform.tween(preview, {
                x: preview.target_x - end_offset * PREVIEW_OFFSET_X,
                y: preview.target_y - end_offset * PREVIEW_OFFSET_Y,
                time: animation_time / 2,
                transition: 'userChoice',
            });
            let scale_end = this._getScaleAtDistance(preview, distance);
            this._manager.platform.tween(preview, {
                opacity: ALPHA * 255,
                scale_x: scale_end,
                scale_y: scale_end,
                scale_z: scale_end,
                time: animation_time / 2,
                transition: this._inBoundsTransition,
            });
        }
    }

    _getScaleAtDistance(preview, distance) {
        if (!this._settings.timeline_preview_scale_with_distance) {
            return preview.scale;
        }
        return preview.scale * Math.pow(this._settings.timeline_preview_scaling_factor, distance);
    }
};
