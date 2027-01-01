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

/* CoverflowAltTab::Switcher:
 *
 * The implementation of the switcher UI. Handles keyboard events.
 */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ColorEffect} from './effects/color_effect.js';
import {GlitchEffect} from './effects/glitch_effect.js';
import {Placement, Direction} from './preview.js';
import {SwipeTracker} from './swipeTracker.js';
import {Preview, findUpperLeftFromCenter} from './preview.js'

import {__ABSTRACT_METHOD__} from './lib.js';

const INITIAL_DELAY_TIMEOUT = 150;
// Extra time [ms] for a closing sub-switcher to finish its animations.
const SUBSWITCHER_CLOSE_GRACE_PERIOD = 250;
const ICON_SIZE = 64;
const ICON_TITLE_SPACING = 10;
const IN_BOUNDS_TRANSITION = 'easeOutQuad';

let CloseReason = class CloseReason {}
CloseReason.ACTIVATE_SELECTED = 1;
CloseReason.NO_ACTIVATION = 2;

export class Switcher {
    _createPreviews() { __ABSTRACT_METHOD__(this, this._createPreviews) }
    _updatePreviews() { __ABSTRACT_METHOD__(this, this._updatePreviews) }

    _previewNext() { __ABSTRACT_METHOD__(this, this._previewNext) }
    _previewPrevious() { __ABSTRACT_METHOD__(this, this._previewPrevious) }

    // eslint-disable-next-line complexity
    constructor(windows, mask, currentIndex, manager, activeMonitor=null, isAppSwitcher=false, parent=null, dBus=false, x_in=0, y_in=0, width_in=0, height_in=0) {
        this._manager = manager;
        this._settings = manager.platform.getSettings();
        this._windows = [...windows];
        this._modifierMask = null;
        this._currentIndex = currentIndex;
        this._lastIndex = currentIndex;
        this._haveModal = false;
        this._tracker = manager.platform.getWindowTracker();
        this._windowManager = global.window_manager;
        this._previews = [];
        this._allPreviews = [];
        // Track only actors hidden by this switcher so teardown does not show
        // actors hidden by another Shell component or extension.
        this._hiddenWindowActors = [];
        this._numPreviewsComplete = 0;
        this._isAppSwitcher = isAppSwitcher;
        this._appWindowsMap = new Map();
        this._x = x_in;
        this._y = y_in;
        this._width = width_in;
        this._height = height_in;
        this._parent = parent;
        this._subSwitchers = new Map();
        this._backgroundColor = null;
        this._windowTitles = [];
        this._windowIconBoxes = [];
        this._toSubSwitcher = null;
        // Set by a sub-switcher so its parent activates the picked window.
        this._windowToActivate = null;
        // The sub-switcher that closed this one and will destroy it when done.
        this._closingSubSwitcher = null;
        this._destroyTimeoutId = 0;
        this._fromSubSwitcher = null;
        this._grab = null;
        this._animatingClosed = false;
        this._dBus = dBus;
        this._fromIndex = currentIndex;
        this._toIndex = currentIndex;
        this._destroyed = false;
        this._logger = this._manager.logger;
        this._iconFadeInOut = this._settings.icon_add_remove_effects === "Fade Only" || this._settings.icon_add_remove_effects === "Fade and Scale";
        this._iconScaleUpDown = this._settings.icon_add_remove_effects === "Scale Only" || this._settings.icon_add_remove_effects === "Fade and Scale";
        this._lastButtonPressPositionX = -1;
        this._lastButtonPressPositionY = -1;
        this._qPressed = false;
        this._inBoundsTransition = IN_BOUNDS_TRANSITION;

        this._logger.log(`Creating Switcher`);
        this._logger.increaseIndent();

        if (activeMonitor !== null)
            this._activeMonitor = activeMonitor;

        this._app = parent ? this._tracker.get_window_app(windows[0]) : null;
        let monitor = this._updateActiveMonitor();

        this._dcid = this._windowManager.connect('destroy', this._windowDestroyed.bind(this));
        this._mcid = this._windowManager.connect('map', this._activateSelected.bind(this));
        manager.platform.switcher = this;
        if (this._parent === null) {
            // Passing null retains the legacy full-stage background. Isolation
            // instead clips it to the monitor captured when switching began.
            let backgroundMonitor = this._settings.switch_per_monitor
                && this._settings.isolate_current_monitor ? monitor : null;
            manager.platform.initBackground(backgroundMonitor);
        }

        // create a container for all our widgets
        let widgetClass = manager.platform.getWidgetClass();
        this.actor = new widgetClass({ visible: true, reactive: true, });
        this.innerActor = new widgetClass({ visible: true, reactive: true, opacity: 255});
        if (this._parent) this.actor.hide();
        this.previewActor = new widgetClass({ visible: true, reactive: true, opacity: 255});
        this.innerActor.add_child(this.previewActor);
        this.previewActor.show();
        this.innerActor.show();
        this.actor.add_child(this.innerActor);
        Main.uiGroup.add_child(this.actor);

        if (this._parent) {
            // Keep app sub-switchers above the parent application switcher.
            Main.uiGroup.set_child_above_sibling(this.actor, this._parent.actor);
        } else {
            Main.uiGroup.set_child_above_sibling(this.actor, manager.platform._backgroundGroup);
        }

        this.gestureInProgress = false;

        let invert = false;
        if (this._settings.switcher_style === "Timeline") {
            if (this._allowsSwipeWrap()) {
                invert = !this._settings.invert_swipes;
            } else {
                invert = this._settings.invert_swipes;
            }
        } else if (this._settings.switcher_style === "Coverflow") {
            invert = this._settings.invert_swipes;
        }

        const swipeTracker = new SwipeTracker(this.actor,
            Clutter.Orientation.HORIZONTAL,
            { allowDrag: true, allowScroll: true, inverted: invert },
            this._manager.platform.getSettings());
        swipeTracker.allowLongSwipes = true;
        swipeTracker.allowWrap = this._allowsSwipeWrap();
        swipeTracker.connect('begin', this._gestureBegin.bind(this));
        swipeTracker.connect('update', this._gestureUpdate.bind(this));
        swipeTracker.connect('end', this._gestureEnd.bind(this));
        this._swipeTracker = swipeTracker;

        if (this._parent === null) {
            this._grabModal();
        }

        if (this._parent === null) {
            this.actor.set_size(monitor.width, monitor.height);
            this.actor.set_position(monitor.x, monitor.y);
        } else {
            this.actor.set_size(this._width, this._height);
            this.actor.set_position(this._x, this._y);
        }
        if (this._settings.switch_per_monitor && this._settings.isolate_current_monitor) {
            this.actor.set_clip(0, 0, this.actor.width, this.actor.height);
        }
        this._modifierMask = manager.platform.getPrimaryModifier(mask);

        if (this._isAppSwitcher) {
            // Find all the apps and associated windows
            for (let metaWin of this._windows) {
                let app = this._tracker.get_window_app(metaWin);
                if (this._appWindowsMap.has(app)) {
                    this._appWindowsMap.get(app).push(metaWin);
                } else {
                    this._appWindowsMap.set(app, [metaWin]);
                }
            }
            /* If only one app, then just switch between the windows of
               that app. */
            if (Array.from(this._appWindowsMap.keys()).length === 1) {
                this._isAppSwitcher = false;
            } else {
                this._logger.log("Creating Sub-switchers")
                this._logger.increaseIndent();
                // For each app, display the first window only
                this._windows = [];
                for (let app of this._appWindowsMap.keys()) {
                    let window = this._appWindowsMap.get(app)[0]
                    this._windows.push(window);
                    if (this._appWindowsMap.get(app).length > 1) {
                        let switcher_class = this._manager.platform.getSettings().switcher_class;
                        this._subSwitchers.set(app, new switcher_class(this._appWindowsMap.get(app), this._modifierMask, 0, this._manager, this._activeMonitor, false, this,
                            this._dBus, this.actor.x, this.actor.y, this.actor.width, this.actor.height));
                    }
                }
                this._logger.decreaseIndent();
                this._logger.log("Creating Sub-switchers DONE")
            }
        }

        if (this._parent === null) this._initialDelayTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, INITIAL_DELAY_TIMEOUT, this.show.bind(this));
        this._logger.decreaseIndent();
        this._logger.log("Creating Switcher DONE");
    }

    _createSubswitcherPreviews() {
        if (this._isAppSwitcher) {
            for (let subswitcher of this._subSwitchers.values()) {            
                let window = subswitcher._windows[0];
                let width = subswitcher.actor.width;
                let height = subswitcher.actor.height;
        
                let scale = 1.0;
                let previewScale = this._settings.preview_to_monitor_ratio;
                let previewWidth = this.actor.width * previewScale;
                let previewHeight = this.actor.height * previewScale;
                if (width > previewWidth || height > previewHeight)
                        scale = Math.min(previewWidth / width, previewHeight / height);
        
                const sourceActor = subswitcher.previewActor;
                let subswitcherPreview = new Preview(window, this, {
                    name: window.get_title(),
                    opacity: 255,
                    source: sourceActor,
                    reactive: true,
                    x: 0,
                    y: 0,
                    translation_x: 0,
                    width: width,
                    height: height,
                    scale_x: 1,
                    scale_y: 1,
                    scale_z: 1,
                    rotation_angle_y: 0,
                    
                });
                subswitcherPreview.target_x = this._previewsCenterPosition.x;
                subswitcherPreview.target_y = this._previewsCenterPosition.y;
                subswitcherPreview.scale = scale;
                subswitcherPreview.set_pivot_point_placement(Placement.TOP_LEFT);
                subswitcherPreview.center_position = {
                    x: findUpperLeftFromCenter(width,
                        this._previewsCenterPosition.x),
                    y: findUpperLeftFromCenter(height,
                        this._previewsCenterPosition.y)
                };
                const formerPreview = this._previews[this._windows.indexOf(window)];
                if (formerPreview) {
                    formerPreview.destroy();
                }
                this._previews[this._windows.indexOf(window)] = subswitcherPreview;
                this._allPreviews[this._allPreviews.indexOf(formerPreview)] = subswitcherPreview;
                this.previewActor.add_child(subswitcherPreview);
            }
        }
    }

    show() {
        this._createPreviews();
        this._createSubswitcherPreviews();

        /*Need to have this.actor shown to get the correct centering of the icon labels. Cannot
        tell you exactly way, because things are close but off if you don't do this.*/
        if (this._parent) this.actor.show();
        for (let i = 0; i < this._windows.length; i++) {
            this._createWindowTitleAndIconAtIndex(i);
        }
        if (this._parent) this.actor.hide();

        if (this._settings.icon_style === "Attached") {
            for (let preview of this._previews) {
                preview.addIcon();
            }
        }

        for (let preview of this._allPreviews) {
            preview.set_reactive(false)
            preview.connect('button-press-event', this._previewButtonPressEvent.bind(this));
            preview.connect('button-release-event', this._previewButtonReleaseEvent.bind(this));
        }

        // Hide real windows while their Coverflow clone actors are displayed.
        // Only hide windows on the current workspace. Hiding (and later
        // re-showing) windows from other workspaces makes them briefly render
        // on the current workspace as non-interactive ghosts on GNOME 48+.
        // In isolation mode, off-monitor actors remain visible and untouched.
        if (this._parent === null) {
            let currentWorkspace = this._manager.workspace_manager.get_active_workspace();
            this._hiddenWindowActors = [];
            for (let child of global.window_group.get_children()) {
                if (child !== global.window_group.get_first_child()
                    && typeof child.get_meta_window === "function"
                    && child.get_meta_window().get_workspace() === currentWorkspace
                    && (!(this._settings.switch_per_monitor
                        && this._settings.isolate_current_monitor)
                        || child.get_meta_window().get_monitor() === this._activeMonitor.index)) {
                    this._hiddenWindowActors.push(child);
                    child.hide();
                }
            }
        }

        if (this._parent === null) this.actor.show();
        if (this._parent !== null) {
            //this.previewActor.set_scale(0, 0);
            //this.previewActor.set_scale_z(0);

            this._updateWindowTitle();
            this._updatePreviews(false);

        }
        this._enablePerspectiveCorrection();
        this._initialDelayTimeoutId = 0;
        for (let preview of this._allPreviews) {
            if (!this._previews.includes(preview)) {
                if (this._parent !== null) {
                    preview.opacity = 0;
                    preview.x = 0;
                    preview.y = 0;
                    preview.scale_x = 0;
                    preview.scale_y = 0;
                    preview.scale_z = 0;
                }
            }
        }
        if (this._parent === null) {
            for (let switcher of this._subSwitchers.values()) {
                switcher.show();
            }
            if (this._settings.start_with_next) {
                this._next();
            } else {
                this._manager.platform.dimBackground();
                this._stopClosing();
                this._showSubswitcher(Direction.TO_RIGHT);
                this._updatePreviews();
                this._updateWindowTitle();
            }
        }

        this._getBackgroundColor();
    }

    _allowsSwipeWrap() {
        if (this._parent !== null)
            return false;
        return this._settings.switcher_style === "Timeline" ||
            this._settings.switcher_looping_method === "Carousel";
    }

    _gestureBegin(tracker) {
        const baseDistance = 400;
        let t = this._previews[this._currentIndex].get_transition('scale-x');
        const progress = t !== null ? (this._currentIndex - this._lastIndex) * t.get_progress() + this._lastIndex :
            this._currentIndex;
        const points = [];
        for (let i = 0; i < this._previews.length; i++) {
            points.push(i);
        }
        tracker.confirmSwipe(baseDistance, points, progress, progress);
        this.gestureInProgress = true;
    }

    _gestureUpdate(_tracker, progress) {
        const nearestCurrentIndextInteger = Math.round(this._currentIndex);
        const nearestProgressIndexInteger = Math.round(progress);
        if (Math.abs(nearestCurrentIndextInteger - nearestProgressIndexInteger) === (this._windows.length)) {
            this._setCurrentIndex(progress);
            if (nearestProgressIndexInteger < nearestCurrentIndextInteger) {
                this._showSubswitcher(Direction.TO_RIGHT);
            } else {
                this._showSubswitcher(Direction.TO_LEFT);
            }
        } else {
            if (this._currentIndex <= nearestCurrentIndextInteger && nearestCurrentIndextInteger < progress) {
                this._setCurrentIndex(progress);
                this._showSubswitcher(Direction.TO_RIGHT);
            } else if (this._currentIndex >= nearestCurrentIndextInteger && nearestCurrentIndextInteger > progress) {
                this._setCurrentIndex(progress);
                this._showSubswitcher(Direction.TO_LEFT);
            }
        }
        this._setCurrentIndex(progress);

        this._updateSubSwitcher();
        this._updateWindowTitle();
        this._updatePreviews(false);
    }

    _gestureEnd(_tracker, _duration, endProgress) {
        this.gestureInProgress = false;
        this._setCurrentIndex(endProgress);
        if (endProgress !== this._toIndex) {
            if (this._direction === Direction.TO_RIGHT) {
                this._showSubswitcher(Direction.TO_LEFT);
            } else {
                this._showSubswitcher(Direction.TO_RIGHT);
            }
        } else {
            this._showSubswitcher(this._direction);
        }
        this._updateWindowTitle();
        this._updatePreviews(false);
    }

    _ungrabModal() {
        if (this._haveModal) {
            this.actor.disconnect(this._key_press_handler_id);
            this.actor.disconnect(this._key_release_handler_id);
            this.actor.disconnect(this._button_press_handler_id);
            this.actor.disconnect(this._button_release_handler_id)
            Main.popModal(this._grab);
            this._haveModal = false;
        }
    }

    _grabModal() {
        if (this._haveModal) return;
        this._key_press_handler_id = this.actor.connect('key-press-event', this._keyPressEvent.bind(this));
        this._key_release_handler_id = this.actor.connect('key-release-event', this._keyReleaseEvent.bind(this));
        this._button_press_handler_id = this.actor.connect('button-press-event', this._buttonPressEvent.bind(this));
        this._button_release_handler_id = this.actor.connect('button-release-event', this._buttonReleaseEvent.bind(this));
        this._grab = Main.pushModal(this.actor)
        if (!this._grab) {
            this._activateSelected();
            return;
        }
        this._haveModal = true;
    }

    _addBackgroundEffectsToPreview(preview) {
        if (this._settings.use_glitch_effect) {
            if (preview.get_effect('glitch-effect') === null) {
                let glitchEffect = new GlitchEffect({});
                preview.add_effect_with_name('glitch-effect', glitchEffect);
            }
            preview.get_effect('glitch-effect').set_enabled(true);
            if (preview._effectCounts['glitch'] === undefined) {
                preview._effectCounts['glitch'] = 0;
            }
            preview._effectCounts['glitch'] += 1;
        }
        if (this._settings.use_tint) {
            let c = this._settings.tint_use_theme_color ? this._settings.switcher_background_color : this._settings.tint_color;
            let b = this._settings.tint_blend;

            preview.addEffect(ColorEffect, { color: [c[0], c[1], c[2], 0] }, 'tint', 'blend', 0.0, b, this._settings.animation_time);
        }

        preview.addEffect(Clutter.DesaturateEffect, { factor:  0.0 }, 'desaturate', 'factor', 0.0, this._settings.desaturate_factor, this._settings.animation_time);
    }

    _addBackgroundEffects() {
        this._logger.debug(`Adding background effects stack: ${new Error().stack}`);
        for (let preview of this._previews) {
            this._logger.log(`Adding background effects to preview: ${preview.metaWin.get_title()}`);
            this._addBackgroundEffectsToPreview(preview);
        }
    }

    _removeBackgroundEffects() {
        this._logger.debug(`Removing background effects stack: ${new Error().stack}`);
        if (this._previews !== null) {
            for (let preview of this._previews) {
                this._logger.log(`Removing background effects from preview: ${preview.metaWin.get_title()}`);
                preview.removeEffect('desaturate', 'factor', 0.0, this._settings.animation_time);
                preview.removeEffect('tint', 'blend', 0.0, this._settings.animation_time);
                if (preview._effectCounts['glitch'] > 0) {
                    preview._effectCounts['glitch'] -= 1;
                    if (preview._effectCounts['glitch'] === 0) {
                        preview.get_effect('glitch-effect').set_enabled(false);
                    }
                }
            }
        }
    }

    _stopClosing() {
        this._animatingClosed = false;
        this._swipeTracker.enabled = true;
        for (let preview of this._allPreviews) {
            if (!this._previews.includes(preview)) {
                if (this._parent === null) {
                    let monitor = Main.layoutManager.monitors[preview.metaWin.get_monitor()];
                    if (!monitor) continue;
                    preview.set_pivot_point_placement(Placement.TOP_LEFT);
                    this._manager.platform.tween(preview, {
                        x: monitor.x - this.actor.x,
                        y: monitor.y - this.actor.y,
                        time: this._getRandomTime(),
                        transition: 'userChoice',
                    });
                    this._manager.platform.tween(preview, {
                        scale_x: 0,
                        scale_y: 0,
                        scale_z: 0,
                        opacity: 0,
                        time: this._getRandomTime(),
                        transition: this._inBoundsTransition,
                    });
                } else {
                    preview.opacity = 0;
                    preview.x = 0;
                    preview.y = 0;
                    preview.scale_x = 0;
                    preview.scale_y = 0;
                    preview.scale_z = 0;
                }
            } else {
                if (this._settings.icon_style === "Attached") {
                   preview.addIcon();
                }
            }
        }
    }

    _showSubswitcher(direction) {
        if (this._isAppSwitcher && !this._settings.switch_application_behaves_like_switch_windows) {
            this._direction = direction;
            const length = this._windows.length;
            let from_index = Math.round(this._currentIndex);
            let to_index = (from_index + length + (direction === Direction.TO_RIGHT ? 1 : -1)) % length;
            if (from_index === (this._windows.length - 1) && direction === Direction.TO_RIGHT) {
                to_index = this._windows.length;
            }
            if (Math.abs(from_index - to_index) === (this._windows.length)) {
                if (from_index === 0 && direction === Direction.TO_LEFT) from_index = this._windows.length;
                else if (to_index === 0 && direction === Direction.TO_RIGHT) to_index = this._windows.length;
            }
            if (!this.gestureInProgress) {
                to_index = this._currentIndex;
                from_index = (this._currentIndex + length + (direction === Direction.TO_RIGHT ? - 1 : 1)) % length;
            }
            this._fromIndex = from_index;
            this._toIndex = to_index;
            this._fromSubSwitcher = this._numberOfWindows(from_index) > 1 ? this._subSwitchers.get(this._tracker.get_window_app(this._windows[from_index % length])) : null;
            this._toSubSwitcher = this._numberOfWindows(to_index) > 1 ? this._subSwitchers.get(this._tracker.get_window_app(this._windows[to_index % length])) : null;
            if (this._toSubSwitcher) {
                this._toSubSwitcher.actor.show();
                Main.uiGroup.set_child_above_sibling(this._toSubSwitcher.actor, this.actor);
                this._addBackgroundEffects();
                let current_index = direction === Direction.TO_RIGHT ? 0 : this._toSubSwitcher._windows.length - 1;
                this._toSubSwitcher._setCurrentIndex(current_index);
                this._toSubSwitcher._updateWindowTitle();
                this._toSubSwitcher._updatePreviews(false);
                if (!this.gestureInProgress) {
                    this._toSubSwitcher._grabModal();
                }
            } else {
                this._removeBackgroundEffects();
            } 
            if (this._fromSubSwitcher && (this._fromSubSwitcher._haveModal || this.gestureInProgress)) {
                this._fromSubSwitcher._ungrabModal();
                this._removeBackgroundEffects();
            }

            this._updateSubSwitcher();
        }
    }

    _getWindowsAtIndex(index) {
        return this._appWindowsMap.get(this._tracker.get_window_app(this._windows[index % this._windows.length]));
    }

    _numberOfWindows(index) {
        const windows = this._getWindowsAtIndex(index % this._windows.length);
        if (windows)
            return windows.length;
        else {
            this._logger.debug(`No windows found at index ${index} for ${this._windows[index].get_title()}`);
            return 1;
        }
    }

    // eslint-disable-next-line complexity
    _updateSubSwitcher() {
        if (this._isAppSwitcher && !this._settings.switch_application_behaves_like_switch_windows) {
            let scale
            let x;
            let progress;
            let to_index = this._toIndex;
            let from_index = this._fromIndex;
            progress = (this._currentIndex - from_index) / (to_index - from_index);
            let is_appswitcher_at_to_index = this._numberOfWindows(to_index) > 1;
            let to_scale = is_appswitcher_at_to_index ? 0.25 : 1;
            let is_appswitcher_at_from_index = this._numberOfWindows(from_index) > 1;
            let from_scale = is_appswitcher_at_from_index ? 0.25 : 1;
            scale = from_scale + progress * (to_scale - from_scale);
            let from_x = is_appswitcher_at_from_index ? 0.375 * this.actor.width : 0;
            let to_x = is_appswitcher_at_to_index ? 0.375 * this.actor.width : 0;
            x = from_x + progress * (to_x - from_x);

            this._manager.platform.tween(this.innerActor, {
                scale_x: scale,
                scale_y: scale,
                scale_z: scale,
                opacity: 255,
                time: this.gestureInProgress ? 0 : this._settings.animation_time,
                transition: this._inBoundsTransition,
            });

            this._manager.platform.tween(this.innerActor, {
                x: x,
                time: this.gestureInProgress ? 0 : this._settings.animation_time,
                transition: 'userChoice',
            });

            for (let switcher of this._subSwitchers.values()) {
                if (switcher !== this._toSubSwitcher && switcher !== this._fromSubSwitcher) {
                    this._manager.platform.tween(switcher.innerActor, {
                        scale_x: 0,
                        scale_y: 0,
                        scale_z: 0,
                        opacity: 0,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                        // This tween cancels the "from" tween below when
                        // cycling quickly, so it has to hide the actor too.
                        // Otherwise it stays on top and blocks pointer events.
                        onComplete: () => switcher.actor.hide(),
                    });
                }
            }
            if (this._toSubSwitcher && !this._toSubSwitcher._animatingClosed) {
                this._manager.platform.tween(this._toSubSwitcher.innerActor, {
                    scale_x: this.gestureInProgress ? progress : 1,
                    scale_y: this.gestureInProgress ? progress : 1,
                    scale_z: this.gestureInProgress ? progress : 1,
                    opacity: this.gestureInProgress ? 255 * progress : 255,
                    time: this.gestureInProgress ? 0 : this._settings.animation_time,
                    transition: this._inBoundsTransition,
                });
            }
            if (this._fromSubSwitcher && !this._fromSubSwitcher._animatingClosed) {
                const fromSubSwitcher = this._fromSubSwitcher;
                this._manager.platform.tween(fromSubSwitcher.innerActor, {
                    scale_x: this.gestureInProgress ? 1-progress : 0,
                    scale_y: this.gestureInProgress ? 1-progress : 0,
                    scale_z: this.gestureInProgress ? 1-progress : 0,
                    opacity: this.gestureInProgress ? 255 * (1 - progress) : 0,
                    time: this.gestureInProgress ? 0 : this._settings.animation_time,
                    transition: this._inBoundsTransition,
                    onComplete: () => {
                        if (!this.gestureInProgress) fromSubSwitcher.actor.hide();
                    },
                });
            }
        }
    }

    _setCurrentIndex(value) {
        this._lastIndex = this._currentIndex;
        this._currentIndex = value;
    }

    _next() {
        if (this._parent === null) this._manager.platform.dimBackground();
        this._stopClosing();
        if (this._windows.length <= 1 && !this._parent) {
            this._setCurrentIndex(0);
            this._updatePreviews(false, 1);
        } else {
            this.actor.set_reactive(false);
            if (this._parent && this._currentIndex === this._previews.length - 1) {
                this._parent._next(false, 1);
                if (this._windows.length <= 1) {
                    this._removeSubSwitcher();
                }
            } else {
                this._previewNext();
            }
            this._showSubswitcher(Direction.TO_RIGHT);
            this.actor.set_reactive(true);
        }
        this._updateWindowTitle();
    }

    _previous() {
        if (this._parent ===  null) this._manager.platform.dimBackground();
        this._stopClosing();
        if (this._windows.length <= 1 && !this._parent) {
            this._setCurrentIndex(0);
            this._updatePreviews(false, -1);
        } else {
            this.actor.set_reactive(false);
            if (this._parent && this._currentIndex === 0) {
                this._parent._previous(false, -1);
                if (this._windows.length <= 1) {
                    this._removeSubSwitcher();
                }
            } else {
                this._previewPrevious();
            }
            this._showSubswitcher(Direction.TO_LEFT);
            this.actor.set_reactive(true);
        }
        this._updateWindowTitle();
    }

    _getBackgroundColor() {
        let widgetClass = this._manager.platform.getWidgetClass();
        let parent = new widgetClass({ visible: false, reactive: false, style_class: 'switcher-list'});
        let actor = new widgetClass({ visible: false, reactive: false, style_class: 'item-box' });
        parent.add_child(actor);
        actor.add_style_pseudo_class('selected');
        Main.uiGroup.add_child(parent);
        const backgroundColor = actor.get_theme_node().get_background_color();
        Main.uiGroup.remove_child(parent);
        let color = new GLib.Variant("(ddd)", [backgroundColor.red/255, backgroundColor.green/255, backgroundColor.blue/255]);
        this._manager.platform._extensionSettings.set_value("switcher-background-color", color);
        return [backgroundColor.red/255, backgroundColor.green/255, backgroundColor.blue/255];
    }

    _updateActiveMonitor() {
        // Always return the original monitor, otherwise, previews ease to the
        // wrong monitor on destroy if you move the mouse to a different monitor.
        if (!this._activeMonitor) {
            if (!this._settings.enforce_primary_monitor)
                this._activeMonitor = Main.layoutManager.currentMonitor;
            else
                this._activeMonitor = Main.layoutManager.primaryMonitor;
        }
        this.num_monitors = global.display.get_n_monitors();
        this.monitors_ltr = [];
        for (let m of Main.layoutManager.monitors) {
            this.monitors_ltr.push(m);
        }

        this.monitors_ltr.sort(function compareFn(A, B) {
            return A.x - B.x;
        });

        this.monitor_number = this._activeMonitor.index;
        return this._activeMonitor;
    }

    _raiseIcons() {
        for (let i = 0; i < this._windows.length; i++) {
            this.previewActor.set_child_above_sibling(this._windowIconBoxes[i], null);
            this.previewActor.set_child_above_sibling(this._windowTitles[i], null);
        }
    }

    /**
     * Create a window title and icon for the given index.
     * @param {number} index - The index of the window.
     * @returns {void}
     */
    _createWindowTitleAndIconAtIndex(index) {
        let overlay_icon_size = this._settings.overlay_icon_size;
        let window_title = new St.Label({
            style_class: 'switcher-list',
            text: this._windows[index].get_title(),
            opacity: this._iconFadeInOut ? 0 : 255,
            scale_x: this._iconScaleUpDown ? 0 : 1,
            scale_y: this._iconScaleUpDown ? 0 : 1,
        });
        this.previewActor.add_child(window_title);
        let app_icon_size;
        let label_offset;
        if (this._settings.icon_style === "Classic") {
            app_icon_size = this._settings.text_scaling_factor * ICON_SIZE ;
            label_offset = this._settings.text_scaling_factor * (ICON_SIZE + ICON_TITLE_SPACING);
        } else {
            app_icon_size = overlay_icon_size;
            label_offset = 0;
        }
        // ellipsize if title is too long
        window_title.set_style("max-width:" + (this.actor.width - 200) + "px;font-weight: bold;padding: 1em;");
        window_title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        let cx = Math.round((this.actor.width) / 2);
        let cy = Math.round(this.actor.height * this._settings.title_position / 8 + this._settings.offset);
        window_title.x = cx - (window_title.width - label_offset) / 2;
        window_title.y = cy - Math.round(window_title.get_height() / 2);
        this._windowTitles[index] = window_title;
        let app = this._tracker.get_window_app(this._windows[index]);
        let icon = app ? app.create_icon_texture(app_icon_size) : null;
        if (!icon) {
            icon = new St.Icon({
                icon_name: 'applications-other',
                icon_size: app_icon_size,
            });
        }
        icon.opacity = this._settings.icon_style === "Classic" ? 255 : 255 * this._settings.overlay_icon_opacity;
        if (this._settings.icon_has_shadow) {
            icon.add_style_class_name("icon-dropshadow");
        }
        let application_icon_box;
        if (this._settings.icon_style === "Classic") {
            application_icon_box = new St.Bin({
                style_class: 'window-iconbox',
                opacity: this._iconFadeInOut ? 0 : 255,
                width: app_icon_size,
                height: app_icon_size,
                scale_x: this._iconScaleUpDown ? 0 : 1,
                scale_y: this._iconScaleUpDown ? 0 : 1,
                x: Math.round(this._windowTitles[index].x - app_icon_size - ICON_TITLE_SPACING),
                y: Math.round(cy - app_icon_size/2)
            });
        } else {
            application_icon_box = new St.Bin({
                style_class: 'window-iconbox',
                width: 1,
                height: 1,
                opacity: this._iconFadeInOut ? 0 : 255,
                pivot_point: new Graphene.Point({x:0.5, y:0.5}),
                scale_x: this._iconScaleUpDown ? 0 : app_icon_size,
                scale_y: this._iconScaleUpDown ? 0 : app_icon_size,
                x: (this.actor.width -  1) / 2,
                y: (this.actor.height - 1) / 2 + this._settings.offset,
            });
        }
        this.previewActor.add_child(application_icon_box);
        application_icon_box.set_child(icon);
        this._windowIconBoxes[index] = application_icon_box;
    }

    // eslint-disable-next-line complexity
    _updateWindowTitle() {
        const app_icon_size = this._settings.overlay_icon_size;
        let idx_low = Math.floor(this._currentIndex);
        let idx_high = Math.ceil(this._currentIndex) % this._windowTitles.length;
        /*Window titles:*/
        for (let [i, window_title] of this._windowTitles.entries()) {
            if (i === idx_low || i === idx_high) continue;
            if (this._iconFadeInOut) {
                let t = window_title.get_transition('opacity');
                if (!t || t.get_interval().peek_final_value() !== 0) {
                    this._manager.platform.tween(window_title, {
                        opacity: 0,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
            }
            if (this._iconScaleUpDown) {
                let tx = window_title.get_transition('scale-x');
                if (!tx || tx.get_interval().peek_final_value() !== 0) {
                    window_title.set_pivot_point(0.5, 0.5);
                    this._manager.platform.tween(window_title, {
                        scale_x: 0,
                        scale_y: 0,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
            }
        }
        /*Icons*/
        for (let [i, icon_box] of this._windowIconBoxes.entries()) {
            if (i === idx_low || i === idx_high) continue;
            if (this._iconScaleUpDown) {
                let tx = icon_box.get_transition('scale-x');
                if (!tx || tx.get_interval().peek_final_value() !== 0) {
                    icon_box.set_pivot_point(0.5, 0.5);
                    this._manager.platform.tween(icon_box, {
                        scale_x: 0,
                        scale_y: 0,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
            }
            if (this._iconFadeInOut) {
                let t = icon_box.get_transition('opacity');
                if (!t || t.get_interval().peek_final_value() !== 0) {
                    this._manager.platform.tween(icon_box, {
                        opacity: 0,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
            }
        }

        if (idx_low === idx_high) {
            let window_title = this._windowTitles[this._currentIndex];
            if (window_title) {
                window_title.set_pivot_point(0.5, 0.5);
                let t = window_title.get_transition('opacity');
                if (!t || t.get_interval().peek_final_value() !== 255) {
                    this._manager.platform.tween(window_title, {
                        opacity: 255,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
                t = window_title.get_transition('scale-x');
                if (!t || t.get_interval().peek_final_value() !== 1) {
                    this._manager.platform.tween(window_title, {
                        scale_x: 1,
                        scale_y: 1,
                        time: this._settings.animation_time,
                        transition: this._inBoundsTransition,
                    });
                }
            }
            if (this._settings.icon_style !== "Attached") {
                let icon_box = this._windowIconBoxes[this._currentIndex];
                if (icon_box) {
                    if (this._iconScaleUpDown) {
                        const scale = this._settings.icon_style === "Classic" ? 1 : app_icon_size;
                        icon_box.set_pivot_point(0.5, 0.5);
                        let tx = icon_box.get_transition('scale-x');
                        if (!tx || tx.get_interval().peek_final_value() !== 1) {
                            this._manager.platform.tween(icon_box, {
                                scale_x: scale,
                                scale_y: scale,
                                time: this._settings.animation_time,
                                transition: this._inBoundsTransition,
                            });
                        }
                    }
                    if (this._iconFadeInOut) {
                        // eslint-disable-next-line no-shadow
                        let t = icon_box.get_transition('opacity');
                        if (!t || t.get_interval().peek_final_value() !== 255) {
                            this._manager.platform.tween(icon_box, {
                                opacity: 255,
                                time: this._settings.animation_time,
                                transition: this._inBoundsTransition,
                            });
                        }
                    }
                }
            }
        } else {
            let window_title_low = this._windowTitles[idx_low];
            let window_title_high = this._windowTitles[idx_high];

            let progress = this._currentIndex - idx_low;
            if (this._iconScaleUpDown) {
                window_title_low.set_scale((1 - progress), (1 - progress));
                window_title_high.set_scale(progress, progress);
            }

            if (this._iconFadeInOut) {
                window_title_low.opacity = 255 * (1 - progress);
                window_title_high.opacity = 255 * progress;
            }

            let icon_box_low = this._windowIconBoxes[idx_low];
            let icon_box_high = this._windowIconBoxes[idx_high];

            let scale = this._settings.icon_style === "Classic" ? 1 : app_icon_size;
            ;
            let alpha = 1;
            if (this._settings.icon_style === "Attached") {
                scale = 0;
                alpha = 0;
            }

            if (this._iconScaleUpDown) {
                icon_box_low.set_scale(scale * (1 - progress), scale * (1 - progress));
                icon_box_high.set_scale(scale * progress, scale * progress);
            }

            if (this._iconFadeInOut) {
                icon_box_low.opacity = alpha * 255 * (1 - progress);
                icon_box_high.opacity = alpha * 255 * progress;
            }
        }
    }

    // eslint-disable-next-line complexity
    _keyPressEvent(_actor, event) {
        if (this.gestureInProgress) return false;
        switch(event.get_key_symbol()) {
            case Clutter.KEY_q:
            case Clutter.KEY_Q:
            case Clutter.F4:
                if (!this._qPressed) {
                    this._qPressed = true;
                    this.removeSelectedWindow(this._windows[this._currentIndex]);
                }
                return true;

            case Clutter.KEY_Return:
                this._activateSelected();
                return true;

            case Clutter.KEY_Escape:
            case Clutter.Escape:
                // Esc -> close CoverFlow
                this._activateWithoutSelection();
                return true;

            case Clutter.KEY_Right:
            case Clutter.Right:
                // Right/Down -> navigate to next preview
                this._next();
                return true;

            case Clutter.KEY_Left:
            case Clutter.Left:
                // Left/Up -> navigate to previous preview
                this._previous();
                return true;

            case Clutter.KEY_d:
            case Clutter.KEY_D:
            case Clutter.d:
            case Clutter.D:
                // D -> Show desktop
                this._showDesktop();
                return true;
        }
        // default alt-tab
        let event_state = event.get_state();
        let action = global.display.get_keybinding_action(event.get_key_code(), event_state);
        switch(action) {
            case Meta.KeyBindingAction.SWITCH_APPLICATIONS:
            case Meta.KeyBindingAction.SWITCH_GROUP:
            case Meta.KeyBindingAction.SWITCH_WINDOWS:
            case this._manager.keybinder.getAction("coverflow-switch-windows"):
            case this._manager.keybinder.getAction("coverflow-switch-windows-on-all-workspaces"):
            case this._manager.keybinder.getAction("coverflow-switch-applications"):
            case this._manager.keybinder.getAction("coverflow-switch-applications-on-all-workspaces"):

                // shift -> backwards
                if (event_state & Clutter.ModifierType.SHIFT_MASK) {
                    this._previous();
                } else {
                    this._next();
                }

                return true;
            case Meta.KeyBindingAction.SWITCH_APPLICATIONS_BACKWARD:
            case Meta.KeyBindingAction.SWITCH_GROUP_BACKWARD:
            case Meta.KeyBindingAction.SWITCH_WINDOWS_BACKWARD:
            case this._manager.keybinder.getAction("coverflow-switch-windows-backward"):
            case this._manager.keybinder.getAction("coverflow-switch-windows-on-all-workspaces-backward"):
            case this._manager.keybinder.getAction("coverflow-switch-applications-backward"):
            case this._manager.keybinder.getAction("coverflow-switch-applications-on-all-workspaces-backward"):

                this._previous();
                return true;
        }

        return true;
    }

    _keyReleaseEvent(_actor, event) {
        switch(event.get_key_symbol()) {
            case Clutter.KEY_q:
            case Clutter.KEY_Q:
            case Clutter.F4:
                    this._qPressed = false;
        }

        if (!this._dBus) {
            let [_x, _y, mods] = global.get_pointer();
            let state = mods & this._modifierMask;
            if (state === 0 && !this._animatingClosed) {
                if (this._initialDelayTimeoutId !== 0)
                    this._setCurrentIndex((this._currentIndex + 1) % this._windows.length);
                this._activateSelected();
            }
        }
        return true;
    }

    _buttonPressEvent(_actor, event) {
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            if (this.gestureInProgress) {
                this._lastButtonPressPositionX = -1;
                this._lastButtonPressPositionY = -1;
                return;
            }
            [this._lastButtonPressPositionX, this._lastButtonPressPositionY] = event.get_coords();
        }
    }

    _buttonReleaseEvent(_actor, event) {
        if (this.gestureInProgress || this._animatingClosed)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            let [x, y] = event.get_coords();
            if (x === this._lastButtonPressPositionX && y === this._lastButtonPressPositionY) {
                this._activateWithoutSelection();
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _previewButtonPressEvent(preview, event) {
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            if (this.gestureInProgress) {
                preview._lastButtonPressPositionX = -1;
                preview._lastButtonPressPositionY = -1;
                return Clutter.EVENT_PROPAGATE;
            }
            [preview._lastButtonPressPositionX, preview._lastButtonPressPositionY] = event.get_coords();
            // Do not let the parent actor treat this as a background click.
            this._lastButtonPressPositionX = -1;
            this._lastButtonPressPositionY = -1;
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _previewButtonReleaseEvent(preview, event) {
        if (this.gestureInProgress)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            for (let [i, p] of this._previews.entries()) {
                let [x, y] = event.get_coords();
                if (x === preview._lastButtonPressPositionX && y === preview._lastButtonPressPositionY) {
                    if (preview === p) {
                        this._setCurrentIndex(i);
                        this._activateSelected(true);
                        return Clutter.EVENT_STOP;
                    }
                }
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _windowDestroyed(wm, actor) {
        this._logger.debug('_windowDestroyed')
        // The main switcher hides every window, but only lists the first one of
        // each app in _windows, so _removeDestroyedWindow() can miss this actor.
        const hiddenIndex = this._hiddenWindowActors.indexOf(actor);
        if (hiddenIndex !== -1) {
            this._hiddenWindowActors.splice(hiddenIndex, 1);
        }
        this._removeDestroyedWindow(actor.meta_window);
    }

    removeSelectedWindow(window) {
        this._logger.debug('removeSelectedWindow')
        this._removeDestroyedWindow(window);
        window.delete(global.get_current_time());
    }

    _checkDestroyed(window) {
        this._removeDestroyedWindow(window);
    }

     /**
     * The app this sub-switcher belonged to has no windows left. Remove the
     * app from the parent switcher and bring the parent back to the foreground.
     *
     * @param {Shell.App|null} app the app this sub-switcher displayed
     */
     _removeSubSwitcher() {
        const app = this._app;
        this._logger.debug(`_removeSubSwitcher app: ${app ? app.get_name() : 'null'}`);
        this._logger.debug(`_removeSubSwitcher stack: ${new Error().stack}`);
        const parent = this._parent;
        const appWindows = parent._appWindowsMap.get(app) || [];
        // The parent lists one window of the app. It is replaced when that
        // window is closed, but may not have been if it closed first.
        const representative = appWindows.find(win => parent._windows.includes(win));

        // Remove this sub-switcher from the parent before the parent updates,
        // so that closing the parent does not destroy this switcher midway.
        if (!representative) parent._appWindowsMap.delete(app);
        
        parent._subSwitchers.delete(app);
     /*    if (representative !== undefined) {
            parent._removeDestroyedWindow(representative);
        } */

        if (parent._toSubSwitcher === this)
            parent._toSubSwitcher = null;
        if (parent._fromSubSwitcher === this)
            parent._fromSubSwitcher = null;
        if (parent._closingSubSwitcher === this)
            parent._closingSubSwitcher = null;

        //this.destroy();

        // The parent closed itself if that was its last app.
        if (parent.isDestroyed() || parent._windows.length === 0)
            return;

        parent._fromIndex = parent._currentIndex;
        parent._toIndex = parent._currentIndex;
        // _updateSubSwitcher() divides by _toIndex - _fromIndex, so restore the
        // parent directly instead of calling it.
        parent._manager.platform.tween(parent.innerActor, {
            scale_x: 1,
            scale_y: 1,
            scale_z: 1,
            opacity: 255,
            time: parent._settings.animation_time,
            transition: parent._inBoundsTransition,
        });
        this._manager.platform.tween(parent.innerActor, {
            x: 0,
            time: parent._settings.animation_time,
            transition: 'userChoice',
        });
        parent._removeBackgroundEffects();
        parent._updateWindowTitle();
        parent._updatePreviews(false);
        this._manager.platform.tween(this.innerActor, {
            x: 0,
            y: 0,
            time: this._settings.animation_time,
            transition: 'userChoice',
        });
        this._manager.platform.tween(this.innerActor, {
            scale_x: 0,
            scale_y: 0,
            scale_z: 0,
            opacity: 0,
            time: this._settings.animation_time,
            transition: this._inBoundsTransition,
            onComplete: () => {
                this.destroy();
            },
        });
        this._ungrabModal();
    }

    _removeDestroyedWindow(window) {
        this._logger.debug(`_removeDestroyedWindow window: ${window.get_title()}`);
        const idx = this._windows.indexOf(window);
        this._logger.debug(`idx: ${idx}`);
        if (idx === -1) {
            this._logger.debug('window already removed.')
            return;
        }

        // Read this before the window can be disposed.
        const app = this._parent !== null
            ? this._parent._tracker.get_window_app(window)
            : null;

        // The parent shows this window for the app, and the app still has
        // other windows. Show one of those instead of dropping the app.
        if (this._isAppSwitcher && this._replaceRepresentativeWindow(window))
            return;

        const preview = this._previews[idx];
        const windowActor = window.get_compositor_private();
        const hiddenWindowActorIndex = this._hiddenWindowActors.indexOf(windowActor);
        const title = this._windowTitles[idx];
        const icon = this._windowIconBoxes[idx];

        preview.startDestroying();
        if (windowActor) {
            windowActor.connect('destroy', () => {
                preview.destroy();
            });
        } else {
            preview.destroy();
        }

        this._windows.splice(idx, 1);
        this._previews.splice(idx, 1);
        this._allPreviews.splice(this._allPreviews.indexOf(preview), 1);
        if (hiddenWindowActorIndex !== -1) {
            this._hiddenWindowActors.splice(hiddenWindowActorIndex, 1);
        }
        this._windowTitles.splice(idx, 1);
        this._windowIconBoxes.splice(idx, 1);
        this._destroyingPreview = preview;
        this._animateClosedWindowTitle(title, this._settings.animation_time);
        this._animateClosedIcon(icon, this._settings.animation_time);
        if (idx >= this._currentIndex) {
            if (this._currentIndex === this._windows.length) {
                this._currentIndex = this._currentIndex - 1;
            }
        } else {
            this._currentIndex = this._currentIndex - 1;
        }
        this._updatePreviews(false, 0);
        if (this._destroyingPreview) {
            this.previewActor.set_child_above_sibling(this._destroyingPreview, null);
        
        }
        if (this._windows.length >= 1) {
            this._updateWindowTitle();
        }
        if (this._parent !== null && this._windows.length === 0) {
            this._logger.debug('no windows left, destroying self');
            this._parent._replaceRepresentativeWindow(window);
            this._removeSubSwitcher(app);
        } else if (this._parent && this._windows.length === 1) {
            this._parent._replaceRepresentativeWindow(window);
            //this._removeSubSwitcher(app);
        } else if (this._windows.length === 0) {
            this._activateWithoutSelection();
        }
        return;
    }

    /**
     * The window this app switcher shows for an app, and the app
     * has other windows. Show another of them in the same slot.
     *
     * @param {Meta.Window} window the closed window
     * @returns {boolean} whether the window was replaced
     */
    _replaceRepresentativeWindow(window) {
        const app = this._tracker.get_window_app(window);
        const appWindows = this._appWindowsMap.get(app);
        const subSwitcher = this._subSwitchers.get(app);
        if (!appWindows || !subSwitcher || subSwitcher.isDestroyed()) {
            this._logger.debug('replaceRepresentativeWindow: no appWindows or subSwitcher or subSwitcher is destroyed');
            return false;
        }

        // The sub-switcher may already have dropped the closed window.
        const replacement = subSwitcher._windows.find(win => win !== window && appWindows.includes(win));
        const replacementPreview = this._allPreviews.find(p => p.metaWin === replacement);
        if (replacement === undefined || replacementPreview === undefined) {
            this._logger.debug('replaceRepresentativeWindow: no replacement or replacementPreview');
            return false;
        }
        const idx = this._windows.indexOf(window);
        if (idx === -1) {
            this._logger.debug('replaceRepresentativeWindow: window not found');
            return false;
        }
        appWindows.splice(appWindows.indexOf(window), 1);
        const oldPreview = this._previews[idx];
        const windowActor = window.get_compositor_private();
        oldPreview.startDestroying();
        if (windowActor) windowActor.connect('destroy', () => oldPreview.destroy());
        else oldPreview.destroy();
        this._allPreviews.splice(this._allPreviews.indexOf(oldPreview), 1);
        oldPreview.opacity = 0;

        const oldTitle = this._windowTitles[idx];
        const oldIcon = this._windowIconBoxes[idx];
        this._animateClosedWindowTitle(oldTitle, this._settings.animation_time);
        this._animateClosedIcon(oldIcon, this._settings.animation_time);

        this._windows[idx] = replacement;
        this._previews[idx] = replacementPreview;

        this._addBackgroundEffectsToPreview(replacementPreview);
        if (this._settings.icon_style === 'Attached') replacementPreview.addIcon(this._getRandomTime());
        this._createWindowTitleAndIconAtIndex(idx);

        this._updatePreviews(false, 0);
        this._updateWindowTitle();
        return true;
    }

    _activateWithoutSelection() {
        // Preview clicks activate first, then the event can bubble to the
        // switcher actor. Do not clear the pending window mid-close or a
        // minimized selection never gets activated after the preview eases away.
        if (this._destroyed || this._animatingClosed)
            return;
        this._currentIndex = -1;
        if (this._parent !== null) {
            // Without previews nothing would report that closing is done.
            if (!this._parent._animatingClosed && this._previews.length > 0) {
                this._parent._closingSubSwitcher = this;
            }
            this._parent._updateSubSwitcher();
            this._parent.animateClosed(CloseReason.NO_ACTIVATION);
        }
        this.animateClosed(CloseReason.ACTIVATE_SELECTED);
    }

    _activateSelected(reset_current_window_title) {
        this._swipeTracker.enabled = false;
        let preview = this._previews[this._currentIndex];
        if (preview) {
            preview.removeHighlight();
        }
        let win = this._windows[this._currentIndex];
        if (win) {      
            if (reset_current_window_title) this._updateWindowTitle();
        }
        if (this._parent) {
            if (!this._parent._animatingClosed) {
                this._parent._closingSubSwitcher = this;
                this._parent._windowToActivate = win ? win : null;
            }
            this._parent.animateClosed(CloseReason.NO_ACTIVATION);
            for (let switcher of this._parent._subSwitchers.values()) {
                if (this !== switcher) {
                    for (let p of switcher._previews) {
                        p.removeIcon(this._getRandomTime());
                        p.removeMouseOverIcon(this._getRandomTime());
                    }
                }
            }
        }
        this.animateClosed(CloseReason.ACTIVATE_SELECTED);
        if (this._isAppSwitcher && !this.isDestroyed()) {
            for (let switcher of this._subSwitchers.values()) {
                for (let p of switcher._allPreviews) {
                    p.removeIcon(this._getRandomTime());
                    p.removeMouseOverIcon(this._getRandomTime());
                }
            }
        }
    }

    _showDesktop() {
        if (this._parent) {
            for (let window of this._windows) {
                if (!window.minimized) {
                    window.minimize();
                }
            }
            this._parent._showDesktop();
            this._activateWithoutSelection();
        } else {
            if (this._isAppSwitcher) {
                for (let app of this._appWindowsMap.keys()) {
                    for (let window of this._appWindowsMap.get(app)) {
                        if (!window.minimized) {
                            window.minimize();
                        }
                    }
                }
            } else {
                for (let window of this._windows) {
                    if (!window.minimized) {
                        window.minimize();
                    }
                }
            }
            this._activateWithoutSelection();
        }
    }

    _getRandomArbitrary(min, max) {
        return Math.random() * (max - min) + min;
    }

    _getRandomTime() {
        return this._settings.animation_time * (this._settings.randomize_animation_times ? this._getRandomArbitrary(0.1, 1) : 1);
    }

    _hide(_reason) {
        this.actor.hide();
    }

    _onPreviewAnimationComplete() {
        this._numPreviewsComplete += 1;
        this._logger.debug(`onPreviewAnimationComplete, this._parent._closingSubSwitcher: ${this._parent !== null && this === this._parent._closingSubSwitcher}`);
        this._logger.debug(`_onPreviewAnimationComplete: ${this._numPreviewsComplete} / ${this._previews.length}`);
        if (this._previews !== null && this._numPreviewsComplete >= this._previews.length) {
            if (this._parent === null) {
                const win = this._windows[this._currentIndex];
                if (win) {
                    this._manager.activateSelectedWindow(win);
                }
                this.destroy();
            } else if (this._parent._closingSubSwitcher === this) {
                // The parent destroys its sub-switchers, including this one,
                // so it has to wait for these previews to finish.
                this._parent.destroy();
            }
        }
    }

    isDestroyed() {
        return this._destroyed;
    }

    /**
     * Fallback for when the closing animations did not destroy the switcher.
     * A closing sub-switcher gets extra time to finish, but not forever: its
     * animations can be cancelled (e.g. a window is closed meanwhile), and this
     * switcher holds the modal grab until it is destroyed.
     */
    destroyAfterBackgroundFade() {
        if (this._closingSubSwitcher === null) {
            this._logger.debug("destroyAfterBackgroundFade: destroying switcher");
            this.destroy();
            return;
        }
        if (this._destroyTimeoutId !== 0) return;
        this._destroyTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SUBSWITCHER_CLOSE_GRACE_PERIOD, () => {
            this._destroyTimeoutId = 0;
            this._logger.debug("destroyAfterBackgroundFade: sub-switcher did not finish, destroying switcher");
            this.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this.isDestroyed()) {
            this._logger.log(`Switcher Already Destroyed`);
            return;
        }

        if (this._destroyTimeoutId !== 0) {
            GLib.Source.remove(this._destroyTimeoutId);
            this._destroyTimeoutId = 0;
        }

        const windowToActivate = this._windowToActivate;
        this._windowToActivate = null;
        if (windowToActivate) {
            this._manager.activateSelectedWindow(windowToActivate);
        }

        this._logger.log(`Destroying Switcher`);
        this._logger.increaseIndent();
        if (this._haveModal) {
            Main.popModal(this._grab);
            this._haveModal = false;
        }

        if (this._isAppSwitcher) {
            this._logger.log("Destroying Sub-switchers");
            this._logger.increaseIndent();
            if (this._subSwitchers !== null) {
                for (let switcher of this._subSwitchers.values()) {
                    switcher.destroy();
                }
            }
            this._logger.decreaseIndent();
            this._logger.log("Destroying Sub-switchers DONE");
        }

        if (this._parent === null && this._initialDelayTimeoutId !== 0) {
            GLib.Source.remove(this._initialDelayTimeoutId);
        }

        if (this._swipeTracker) {
            this._swipeTracker.destroy();
        }

        this._swipeTracker = null;
        this._windows = null;
        this._appWindowsMap = null;
        this._subSwitchers = null;
        this._windowTitles = null;
        this._windowIconBoxes = null;
        this._previews = null;
        this._allPreviews = null;
        this._initialDelayTimeoutId = 0;
        this._windowManager.disconnect(this._dcid);
        this._windowManager.disconnect(this._mcid);

        if (this._parent === null) this._manager.platform.removeBackground();
        if (this._parent === null) {
            for (let child of this._hiddenWindowActors) {
                if (child) {
                    if (typeof child.get_meta_window === "function") {
                        let metaWin = child.get_meta_window();
                        if (metaWin !== null && !metaWin.minimized) {
                            child.show();
                        }
                    }
                }
            }
        }
        this._hiddenWindowActors = null;
        if (this._parent === null) {
            this._disablePerspectiveCorrection();
        }
        Main.uiGroup.remove_child(this.actor);
        this._destroyed = true;
        this._logger.decreaseIndent();
        this._logger.log("Destroying Switcher DONE");
    }

    _animateClosedWindowTitle(window_title, time) {
        if (this._iconFadeInOut) {
            this._manager.platform.tween(window_title, {
                opacity: 0,
                time: time,
                transition: this._inBoundsTransition,
            });
        }
        if (this._iconScaleUpDown) {
            window_title.set_pivot_point(0.5, 0.5);
            this._manager.platform.tween(window_title, {
                scale_x: 0,
                scale_y: 0,
                time: time,
                transition: this._inBoundsTransition,
            });
        }
    }

    _animateClosedIcon(icon_box, time) {
        if (this._iconScaleUpDown) {
            icon_box.set_pivot_point(0.5, 0.5);
            this._manager.platform.tween(icon_box, {
                scale_x: 0,
                scale_y: 0,
                time: time,
                transition: this._inBoundsTransition,
            });
        }
        if (this._iconFadeInOut) {
            this._manager.platform.tween(icon_box, {
                opacity: 0,
                time: time,
                transition: this._inBoundsTransition,
            });
        }
    }

    // eslint-disable-next-line complexity
    animateClosed(reason=CloseReason.ACTIVATE_SELECTED) {
        if (this._animatingClosed) return;
        this._animatingClosed = true;
        if (this._parent) {
            this._ungrabModal();
        }
        if (this._initialDelayTimeoutId === 0) {
            // window title and icon
            for (let window_title of this._windowTitles) {
                this._animateClosedWindowTitle(window_title, this._settings.animation_time);
            }
            for (let icon_box of this._windowIconBoxes) {
                this._animateClosedIcon(icon_box, this._settings.animation_time);
            }
            this._removeBackgroundEffects();

            if (this._parent === null) this._manager.platform.lightenBackground(this);

            // preview windows
            let currentWorkspace = this._manager.workspace_manager.get_active_workspace();
            if (reason === CloseReason.ACTIVATE_SELECTED) {
                for (let [i, preview] of this._previews.entries()) {
                    let metaWin = preview.metaWin;

                    let animation_time = this._getRandomTime();
                    // If the current index is -1, ensure some preview, the 0th one, is animated
                    // for the full animation time to allow other animations to finish (like the 
                    // overlay icons animating closed). 
                    if (i === this._currentIndex || (i === 0 && this._currentIndex === -1)) {
                        animation_time = this._settings.animation_time;
                    }
                    preview.removeIcon(animation_time);
                    preview.removeMouseOverIcon(animation_time);
                    if ((!metaWin.minimized || i === this._currentIndex) && metaWin.get_workspace() === currentWorkspace) {
                        let rect = metaWin.get_buffer_rect();
                        this._manager.platform.tween(preview, {
                            x: rect.x - this.actor.x,
                            y: rect.y - this.actor.y,
                            translation_x: 0,
                            rotation_angle_y: 0.0,
                            onComplete: this._onPreviewAnimationComplete.bind(this),
                            time: animation_time,
                            transition: 'userChoice',
                        });
                        this._manager.platform.tween(preview, {
                            scale_x: 1,
                            scale_y: 1,
                            scale_z: 1,
                            opacity: 255,
                            time: animation_time,
                            transition: this._inBoundsTransition
                        });
                    } else {
                        let monitor = Main.layoutManager.monitors[preview.metaWin.get_monitor()];
                        let pivot_point = preview.get_pivot_point_placement(Placement.TOP_LEFT);
                        preview.makeBottomLayer(this.previewActor);
                        this._manager.platform.tween(preview, {
                            x: monitor.x - this.actor.x,
                            y: monitor.y - this.actor.y,
                            translation_x: 0,
                            pivot_point: pivot_point,
                            rotation_angle_y: 0.0,
                            onComplete: this._onPreviewAnimationComplete.bind(this),
                            time: animation_time,
                            transition: 'userChoice',
                        });
                        this._manager.platform.tween(preview, {
                            scale_x: 0,
                            scale_y: 0,
                            scale_z: 0,
                            opacity: 0,
                            time: animation_time,
                            transition: this._inBoundsTransition
                        });
                    }
                }
                for (let preview of this._allPreviews) {
                    preview.makeTopLayer(this.previewActor);
                    let transient_for_window = preview.metaWin.get_transient_for();
                    if (transient_for_window !== null) {
                        for (let p of this._allPreviews) {
                            if (p.metaWin === transient_for_window) {
                                this.previewActor.set_child_above_sibling(preview, p);
                            }
                        }
                    }
                    if (!this._previews.includes(preview) && preview.metaWin.get_workspace() === currentWorkspace && !preview.metaWin.minimized) {
                        let rect = preview.metaWin.get_buffer_rect();
                        let atime = this._getRandomTime();
                        this._manager.platform.tween(preview, {
                            x: rect.x - this.actor.x,
                            y: rect.y - this.actor.y,
                            translation_x: 0,
                            rotation_angle_y: 0.0,
                            time: atime,
                            transition: 'userChoice',
                        });
                        this._manager.platform.tween(preview, {
                            scale_x: 1,
                            scale_y: 1,
                            scale_z: 1,
                            opacity: 255,
                            time: atime,
                            transition: this._inBoundsTransition,
                        });
                    }
                }
                if (this._currentIndex >= 0) {
                    let current_preview = this._previews[Math.round(this._currentIndex)];
                    let current_preview_transient = current_preview.metaWin.get_transient_for()
                    if (current_preview_transient !== null) {
                        for (let p of this._allPreviews) {
                            if (p.metaWin === current_preview_transient) {
                                p.makeTopLayer(this.previewActor);
                                break;
                            }
                        }
                    }
                    current_preview.makeTopLayer(this.previewActor);
                    for (let p of this._allPreviews) {
                        if (p.metaWin.get_transient_for() === current_preview.metaWin) {
                            this.previewActor.set_child_above_sibling(p, current_preview);
                        }
                    }
                }
                this._raiseIcons();
            } else {
                for (let [i, preview] of this._allPreviews.entries()) {
                    let animation_time = this._getRandomTime();
                    if (i === this._currentIndex) {
                        animation_time = this._settings.animation_time;
                    }
                    preview.removeIcon(animation_time);
                    preview.removeMouseOverIcon(animation_time);
                }
                let monitor = this._updateActiveMonitor();
                this._manager.platform.tween(this.actor, {
                    scale_x: 0,
                    scale_y: 0,
                    scale_z: 0,
                    opacity: 0,
                    time: this._settings.animation_time,
                    transition: this._inBoundsTransition,
                    // No onComplete: the sub-switcher that closed this one
                    // destroys it once its own previews finish animating.
                });
                this._manager.platform.tween(this.actor, {
                    x: monitor.x,
                    y: monitor.y,
                    time: this._settings.animation_time,
                    transition: 'userChoice',
                });
            }
        } else {
            // No closing animation runs when the switcher was never shown
            // (quick Alt+Tab) or for sub-switchers. Activate the selection
            // directly instead of waiting for an animation completion callback.
            if (reason === CloseReason.ACTIVATE_SELECTED && this._currentIndex >= 0) {
                const win = this._windows[this._currentIndex];
                if (win) {
                    this._manager.activateSelectedWindow(win);
                }
            }
            this.destroy();
        }
    }

    /* Code that ensures redrawing even if the compositor thinks there
    should be clipping. Necessary because nmoving the camera does
    not move the clipping pov so the compositor thinks some things don't need
    redrawing because they are blocked by other things, but that's only
    true from the perspective of the centered camera. For some reason this
    works better than the inhibitCulling method which doesn't seem to work.

    Code stolen from the blur my shell extension, blur-my-shell@aunetx.*/
    /// Add the Clutter debug flag.
    _disable_clipped_redraws() {
        Clutter.add_debug_flags(
            null, Clutter.DrawDebugFlag.DISABLE_CLIPPED_REDRAWS, null
        );
    }

    /// Remove the Clutter debug flag.
    _reenable_clipped_redraws() {
        Clutter.remove_debug_flags(
            null, Clutter.DrawDebugFlag.DISABLE_CLIPPED_REDRAWS, null
        );
    }

    /*
     *
     * The following code that centers the camera on an off-center monitor
     * is taken from the Desktop Cube extension.
     * https://github.com/Schneegans/Desktop-Cube/blob/fa07fba3016ede5049eace2c028a7ba34dae12ef/extension.js#L1032-L1174
     *
     */

    // Calls inhibit_culling on the given actor and recursively on all mapped children.
    _inhibitCulling(actor) {
        if (actor.mapped) {
            actor.inhibit_culling();
            actor._culling_inhibited = true;
            actor.get_children().forEach(c => this._inhibitCulling(c));
        }
    };

    // Calls uninhibit_culling on the given actor and recursively on all children. It will
    // only call uninhibit_culling() on those actors which were inhibited before.
    _uninhibitCulling(actor) {
        if (actor._culling_inhibited) {
            delete actor._culling_inhibited;
            actor.uninhibit_culling();
            actor.get_children().forEach(c => this._uninhibitCulling(c));
        }
    };
    // Usually, GNOME Shell uses one central perspective for all monitors combined. This
    // results in a somewhat sheared appearance of the cube on multi-monitor setups where
    // the primary monitor is not in the middle (or cubes are shown on multiple monitors).
    // With the code below, we modify the projection and view matrices for each monitor so
    // that each monitor uses its own central perspective. This seems to be possible on
    // Wayland only. On X11, there's only one set of projection and view matrices for all
    // monitors combined, so we tweak them so that the projection center is in the middle of
    // the primary monitor. So it will at least only look bad on X11 if the cube is shown on
    // all monitors...
    _enablePerspectiveCorrection() {
        if (this._settings.perspective_correction_method !== "Move Camera") return;
        if (this._parent !== null) return;
        this._disable_clipped_redraws();
        this._stageBeforeUpdateID = global.stage.connect('before-update', (stage, view) => {
            // Do nothing if neither overview or desktop switcher are shown.
            if (!this.actor.visible) {
                return;
            }

            // Usually, the virtual camera is positioned centered in front of the stage. We will
            // move the virtual camera around. These variables will be the new stage-relative
            // coordinates of the virtual camera.
            let cameraX, cameraY;

            cameraX = this.actor.x + this.actor.width / 2;
            cameraY = this.actor.y + this.actor.height / 2;

            // This is the offset to the original, centered camera position. Y is flipped due to
            // some negative scaling at some point in Mutter.
            const camOffsetX = stage.width / 2 - cameraX;
            const camOffsetY = cameraY - stage.height / 2;

            const z_near = stage.perspective.z_near;
            const z_far  = stage.perspective.z_far;

            // The code below is copied from Mutter's Clutter.
            // https://gitlab.gnome.org/GNOME/mutter/-/blob/main/clutter/clutter/clutter-stage.c#L2255
            const A = 0.57735025882720947265625;
            const B = 0.866025388240814208984375;
            const C = 0.86162912845611572265625;
            const D = 0.00872653536498546600341796875;

            const z_2d = z_near * A * B * C / D + z_near;

            // The code below is copied from Mutter's Clutter as well.
            // https://gitlab.gnome.org/GNOME/mutter/-/blob/main/clutter/clutter/clutter-stage.c#L2270
            const top    = z_near * Math.tan(stage.perspective.fovy * Math.PI / 360.0);
            const left   = -top * stage.perspective.aspect;
            const right  = top * stage.perspective.aspect;
            const bottom = -top;

            const left_2d_plane   = left / z_near * z_2d;
            const right_2d_plane  = right / z_near * z_2d;
            const bottom_2d_plane = bottom / z_near * z_2d;
            const top_2d_plane    = top / z_near * z_2d;

            const width_2d_start  = right_2d_plane - left_2d_plane;
            const height_2d_start = top_2d_plane - bottom_2d_plane;

            const width_scale  = width_2d_start / stage.width;
            const height_scale = height_2d_start / stage.height;
            // End of the copy-paste code.

            // Compute the required offset of the frustum planes at the near plane. This
            // basically updates the projection matrix according to our new camera position.
            const offsetX = camOffsetX * width_scale / z_2d * z_near;
            const offsetY = camOffsetY * height_scale / z_2d * z_near;

            // Set the new frustum.
            view.get_framebuffer().frustum(left + offsetX, right + offsetX, bottom + offsetY,
                                           top + offsetY, z_near, z_far);

            // Translate the virtual camera. This basically updates the view matrix according to
            // our new camera position.
            view.get_framebuffer().push_matrix();
            view.get_framebuffer().translate(camOffsetX * width_scale,
                                             camOffsetY * height_scale, 0);

            this._inhibitCulling(this.actor);
        });

        // Revert the matrix changes before the update,
        this._stageAfterUpdateID = global.stage.connect('after-update', (stage, view) => {
            // Nothing to do if neither overview or desktop switcher are shown.
            if (!this.actor.visible) {
                return;
            }

            view.get_framebuffer().pop_matrix();
            view.get_framebuffer().perspective(stage.perspective.fovy, stage.perspective.aspect,
                                               stage.perspective.z_near,
                                               stage.perspective.z_far);
            this._uninhibitCulling(this.actor);
        });
    }

    // Reverts the changes done with the method above.
    _disablePerspectiveCorrection() {
        // Pop any matrices left on the stack if we disconnect mid-frame.
        if (this._perspectiveMatrixPushed) {
            for (let fb of this._perspectiveMatrixPushed.values()) {
                try {
                    fb.pop_matrix();
                } catch {
                    // Stack may already be cleared by the compositor.
                }
            }
            this._perspectiveMatrixPushed.clear();
            this._perspectiveMatrixPushed = null;
        }

        if (this._stageBeforeUpdateID) {
            global.stage.disconnect(this._stageBeforeUpdateID);
            this._stageBeforeUpdateID = 0;
        }

        if (this._stageAfterUpdateID) {
            global.stage.disconnect(this._stageAfterUpdateID);
            this._stageAfterUpdateID = 0;
        }
        this._reenable_clipped_redraws();
    }
}
