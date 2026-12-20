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

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

/**
 * Direction and Placement properties values are set to be compatible with deprecated
 * Clutter.Gravity.
 */

export class Direction {}
Direction.TO_RIGHT = 3;
Direction.TO_LEFT = 7;

export class Placement {}
Placement.TOP = 1;
Placement.TOP_RIGHT = 2;
Placement.RIGHT = 3;
Placement.BOTTOM_RIGHT = 4;
Placement.BOTTOM = 5;
Placement.BOTTOM_LEFT = 6;
Placement.LEFT = 7;
Placement.TOP_LEFT = 8;
Placement.CENTER = 9;

const BASE_ICON_SIZE = 8192

export const Preview = GObject.registerClass({
    GTypeName: "Preview",
}, class PreviewClass extends Clutter.Clone {
    constructor(window, switcher, ...args) {
        super(...args);
        this.metaWin = window;
        this.switcher = switcher;
        this._icon = null;
        this._mouseOverIcon = null;
        this._highlight = null;
        this._flash = null;
        this._highlightBox = null;
        this._flashBox = null;
        this._applicationIconBox = null;
        this._mouseOverIconBox = null;
        this._entered = false;
        this._effectCounts = {};
        this._destroying = false;
        this._iconSize = BASE_ICON_SIZE;

        this._highlightBox = this.makePreviewBox();
        this._flashBox = this.makePreviewBox();
        this._applicationIconBox = this.makePreviewBox();
        this._mouseOverIconBox = this.makePreviewBox();

        this.switcher.previewActor.add_child(this._highlightBox);
        this.switcher.previewActor.set_child_above_sibling(this._highlightBox, this);
        this.switcher.previewActor.add_child(this._flashBox);
        this.switcher.previewActor.set_child_above_sibling(this._flashBox, this._highlightBox);
        this.switcher.previewActor.add_child(this._applicationIconBox);
        this.switcher.previewActor.set_child_above_sibling(this._applicationIconBox, this._flashBox);
        this.switcher.previewActor.add_child(this._mouseOverIconBox);
        this.switcher.previewActor.set_child_above_sibling(this._mouseOverIconBox, this._applicationIconBox);
    }

    makePreviewBox() {
        let box = new St.Bin({
            reactive: false,
        });
        let constraint = Clutter.BindConstraint.new(this, Clutter.BindCoordinate.ALL, 0);
        box.add_constraint(constraint);
        this.bind_property('rotation_angle_y', box, 'rotation_angle_y',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('pivot_point', box, 'pivot_point',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('translation_x', box, 'translation_x',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('scale_x', box, 'scale_x',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('scale_y', box, 'scale_y',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('scale_z', box, 'scale_z',
            GObject.BindingFlags.SYNC_CREATE);
        this.bind_property('opacity', box, 'opacity',
            GObject.BindingFlags.SYNC_CREATE);
        return box;
    }

    /**
     * Make the preview above all other children layers in the given parent.
     *
     * @param {Object} parent The preview parent. If is not its real parent,then the
     * behaviour is undefined.
     * @return {void}
     */
    makeTopLayer(parent) {
        if (this.raise_top) {
            this.raise_top()
            this._highlightBox.raise_top();
            this._flashBox.raise_top();
            this._applicationIconBox.raise_top();
            this._mouseOverIconBox.raise_top();
            this.switcher._raiseIcons();
        } else if (parent.set_child_above_sibling) {
            parent.set_child_above_sibling(this, null);
            parent.set_child_above_sibling(this._highlightBox, this);
            parent.set_child_above_sibling(this._flashBox, this._highlightBox);
            parent.set_child_above_sibling(this._applicationIconBox, this._flashBox);
            parent.set_child_above_sibling(this._mouseOverIconBox, this._applicationIconBox);
            this.switcher._raiseIcons();
        } else {
            // Don't throw anything here, it may cause unstabilities
            this.switcher._logger.error("No method found for making preview the top layer");
        }
    }

    /**
     * Make the preview below all other children layers in the given parent.
     *
     * @param {Object} parent The preview parent. If is not its real parent,then the
     * behaviour is undefined.
     * @return {void}
     */
    makeBottomLayer(parent) {
        if (this.lower_bottom) {
            this._applicationIconBox.lower_bottom();
            this._flashBox.lower_bottom();
            this._highlightBox.lower_bottom();
            this._mouseOverIconBox.lower_bottom();
            this.lower_bottom()
        } else if (parent.set_child_below_sibling) {
            parent.set_child_below_sibling(this, null);
            parent.set_child_above_sibling(this._highlightBox, this);
            parent.set_child_above_sibling(this._flashBox, this._highlightBox);
            parent.set_child_above_sibling(this._applicationIconBox, this._flashBox);
            parent.set_child_above_sibling(this._mouseOverIconBox, this._applicationIconBox);
        } else {
            // Don't throw anything here, it may cause unstabilities
            this.switcher._logger.error("No method found for making preview the bottom layer");
        }
    }

    addEffect(effect_class, constructor_argument, name, parameter_name, from_param_value, param_value, duration) {
        duration = 0.99 * 1000.0 * duration;
        let effect_name = name + "-effect";
        let add_transition_name = effect_name + "-add";
        let remove_transition_name = effect_name + "-remove";
        let property_transition_name = `@effects.${effect_name}.${parameter_name}`;
        if (!(name in this._effectCounts)) {
            this._effectCounts[name] = 0;
        }
        if (this.get_transition(remove_transition_name) !== null) {
            this.remove_transition(remove_transition_name);
            let transition = Clutter.PropertyTransition.new(property_transition_name);
            transition.progress_mode = Clutter.AnimationMode.LINEAR;
            transition.duration = duration;
            transition.remove_on_complete = true;
            transition.set_from(this.get_effect(effect_name)[parameter_name]);
            transition.set_to(param_value);
            this.get_effect(effect_name)[parameter_name] = 1.0;
            this.add_transition(add_transition_name, transition);
            transition.connect('new-frame', (_timeline, _msecs) => {
                this.queue_redraw();
            });
        } else if (this._effectCounts[name] === 0) {
            if (this.get_transition(add_transition_name) === null) {
                let transition = Clutter.PropertyTransition.new(property_transition_name);
                transition.progress_mode = Clutter.AnimationMode.LINEAR;
                transition.duration = duration;
                transition.remove_on_complete = true;
                transition.set_to(param_value);
                transition.set_from(from_param_value);
                this._newFrameCount = 0;
                this.add_effect_with_name(effect_name, new effect_class(constructor_argument));
                this.add_transition(add_transition_name, transition);
                this._effectCounts[name] = 1;
                transition.connect('new-frame', (_timeline, _msecs) => {
                    this.queue_redraw();
                });
            }
        } else {
            this._effectCounts[name] += 1;
        }
    }

    removeEffect(name, parameter_name, value, duration) {
        duration = 0.99 * 1000.0 * duration;
        let effect_name = name + "-effect";
        let add_transition_name = effect_name + "-add";
        let remove_transition_name = effect_name + "-remove";
        let property_transition_name = `@effects.${effect_name}.${parameter_name}`;
        if (this._effectCounts[name] > 0) {
            if (this._effectCounts[name] === 1) {
                this.remove_transition(add_transition_name);
                if (this.get_transition(remove_transition_name) === null) {
                    let transition = Clutter.PropertyTransition.new(property_transition_name);
                    transition.progress_mode = Clutter.AnimationMode.LINEAR;
                    transition.duration = duration;
                    transition.remove_on_complete = true;
                    transition.set_from(this.get_effect(effect_name)[parameter_name]);
                    transition.set_to(value);
                    this.get_effect(effect_name)[parameter_name] = 1.0;
                    this.add_transition(remove_transition_name, transition);
                    transition.connect("completed", (_trans) => {
                        this.remove_effect_by_name(effect_name);
                        this._effectCounts[name] = 0;
                    });
                }
            } else {
                this._effectCounts[name] -= 1;
            }
        }
    }

    _getHighlightStyle(alpha) {
        let color = this.switcher._settings.highlight_use_theme_color ? this.switcher._getBackgroundColor() : this.switcher._settings.highlight_color;
        let style =`background-color: rgba(${255*color[0]}, ${255*color[1]}, ${255*color[2]}, ${alpha})`;
        return style;
    }

    addHighlight() {
        if (this._highlight === null) {
            this._highlight = new St.Bin({
                opacity: 0,
                width: this.width,
                height: this.height,
                x: 0,
                y: 0,
                reactive: false,
            });
            this._highlight.set_style(this._getHighlightStyle(0.666));
            this._highlightBox.set_child(this._highlight);
        }
        if (this._flash === null) {
            this._flash = new St.Bin({
                width: this.width,
                height: this.height,
                opacity: 255,
                reactive: false,
                x: 0,
                y: 0,
            });
            this._flash.set_style(this._getHighlightStyle(1));
            this._flashBox.set_child(this._flash);
            this._flash.ease({
                opacity: 0,
                duration: 500,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                onComplete: () => {
                    this._pulseHighlight();
                }
            });
        }
        this.switcher._raiseIcons();
    }

    removeHighlight() {
        if (this._highlight !== null) {
            this._highlight.ease({
                opacity: 0,
                duration: 300,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUINT,
                onComplete: () => {
                    if (this._highlight !== null) {
                        this._highlight.destroy()
                        this._highlight = null;
                    }
                },
            });
        }
        if (this._flash !== null) {
            this._flash.destroy();
            this._flash = null;
        }
    }

    _pulseHighlight() {
        if (this._highlight === null) return;
        this._highlight.ease({
            opacity: 255,
            duration: 2000,
            mode: Clutter.AnimationMode.EASE_IN_OUT_QUINT,
            onComplete: () => {
                this._highlight.ease({
                    opacity: 80,
                    duration: 1400,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUINT,
                    onComplete: () => {
                        this._pulseHighlight();
                    },
                });
            },
        });
    }
    
    addIcon() {
        const target_size = this.switcher._settings.overlay_icon_size;
        let shortest_side_length = Math.min(this.width, this.height)
        let scale = target_size / Math.min(shortest_side_length, this._iconSize) / this.scale;
        if (this._icon === null) {
            const app = this.switcher._tracker.get_window_app(this.metaWin);
            this._icon = app ? app.create_icon_texture(this._iconSize) : null;
            if (this._icon === null) {
                this._icon = new St.Icon({
                    icon_name: 'applications-other',
                    icon_size: this._iconSize,
                });
            }

            this._applicationIconBox.set_child(this._icon);
            this._icon.set_pivot_point(0.5, 0.5);
            this._icon.set_scale(this.switcher._iconScaleUpDown ? 0 : scale, this.switcher._iconScaleUpDown ? 0 : scale);
            this._icon.opacity = 255 * this.switcher._settings.overlay_icon_opacity;

            if (this.switcher._iconScaleUpDown) {
                this.switcher._manager.platform.tween(this._icon, {
                    transition: 'easeInOutQuint',
                    scale_x: scale,
                    scale_y: scale,
                    time: this.switcher._getRandomTime(),
                });
            }
            this.switcher._manager.platform.tween(this._applicationIconBox, {
                transition: 'easeInOutQuint',
                opacity: 255,
                time: this.switcher._getRandomTime(),
                onComplete:  () => {
                    this.bind_property('opacity', this._applicationIconBox, 'opacity',
                        GObject.BindingFlags.DEFAULT);
                }
            });
        } else {
            this._icon.removing = false;
            if (this.switcher._iconScaleUpDown) {
                let t = this._icon.get_transition('scale_x');
                if (!t || t.get_interval().peek_final_value() !== scale) {
                    this.switcher._manager.platform.tween(this._icon, {
                        transition: 'easeInOutQuint',
                        scale_x: scale,
                        scale_y: scale,
                        time: this.switcher._getRandomTime(),
                    });
                }
            }
            let t = this._applicationIconBox.get_transition('opacity');
            if (!t || t.get_interval().peek_final_value() !== 255) {
                this.switcher._manager.platform.tween(this._applicationIconBox, {
                    opacity: 255,
                    time: this.switcher._getRandomTime(),
                    transition: 'easeInOutQuint',
                });
            }
        }

        if (this.switcher._settings.icon_has_shadow) {
            this._icon.add_style_class_name("icon-dropshadow");
        }
    }

    
    addMouseOverIcon(rescaleFactor = 0.25,placement = Graphene.Point({ x: 0.5, y: 0.5 })) {
        const target_size = this.switcher._settings.overlay_icon_size;
        let shortest_side_length = Math.min(this.width, this.height)
        let scale = rescaleFactor * target_size / Math.min(shortest_side_length, this._iconSize) / this.scale;
        if (this._mouseOverIcon === null) {
            const app = this.switcher._tracker.get_window_app(this.metaWin);
            this._mouseOverIcon = app ? app.create_icon_texture(this._iconSize) : null;
            if (this._mouseOverIcon === null) {
                this._mouseOverIcon = new St.Icon({
                    icon_name: 'applications-other',
                    icon_size: this._iconSize,
                });
            }
            const pivot_point = this.get_pivot_point_placement(placement);
            this._mouseOverIcon.set_translation((pivot_point.x - 0.5) * this.width, (pivot_point.y - 0.5) * this.height, 0);
            this._mouseOverIconBox.set_child(this._mouseOverIcon);
            this._mouseOverIcon.set_pivot_point(0.5, 0.5);
            this._mouseOverIcon.set_scale(this.switcher._iconScaleUpDown ? 0 : scale, this.switcher._iconScaleUpDown ? 0 : scale);
            this._mouseOverIcon.opacity = 255 * this.switcher._settings.overlay_icon_opacity;
            this._mouseOverIcon.placement = placement;
            if (this.switcher._iconScaleUpDown) {
                this.switcher._manager.platform.tween(this._mouseOverIcon, {
                    transition: 'easeInOutQuint',
                    scale_x: scale,
                    scale_y: scale,
                    time: this.switcher._getRandomTime(),
                });
            }
            this.switcher._manager.platform.tween(this._mouseOverIconBox, {
                transition: 'easeInOutQuint',
                opacity: 255,
                time: this.switcher._getRandomTime(),
                onComplete:  () => {
                    this.bind_property('opacity', this._mouseOverIconBox, 'opacity',
                        GObject.BindingFlags.DEFAULT);
                }
            });
        } else {
            if (this._mouseOverIcon.placement !== placement) {
                const pivot_point = this.get_pivot_point_placement(placement);
                this.switcher._manager.platform.tween(this._mouseOverIcon, {
                    transition: 'userChoice',
                    translation_x: (pivot_point.x - 0.5) * this.width,
                    translation_y: (pivot_point.y - 0.5) * this.height,
                    time: this.switcher._getRandomTime(),
                });
                this._mouseOverIcon.placement = placement;
            }

            this._mouseOverIcon.removing = false;
            if (this.switcher._iconScaleUpDown) {
                let t = this._mouseOverIcon.get_transition('scale_x');
                if (!t || t.get_interval().peek_final_value() !== scale) {
                    this.switcher._manager.platform.tween(this._mouseOverIcon, {
                        transition: 'easeInOutQuint',
                        scale_x: scale,
                        scale_y: scale,
                        time: this.switcher._getRandomTime(),
                    });
                }
            }
            let t = this._mouseOverIconBox.get_transition('opacity');
            if (!t || t.get_interval().peek_final_value() !== 255) {
                this.switcher._manager.platform.tween(this._mouseOverIconBox, {
                    opacity: 255,
                    time: this.switcher._getRandomTime(),
                    transition: 'easeInOutQuint',
                });
            }
        }
        if (this.switcher._settings.icon_has_shadow) {
            this._icon.add_style_class_name("icon-dropshadow");
        }
    }

    removeIcon() {
        if (this._icon !== null && !this._icon.removing) {
            this._icon.removing = true;
            if (this.switcher._iconFadeInOut) {
                this.switcher._manager.platform.tween(this._applicationIconBox, {
                    transition: 'easeInOutQuint',
                    opacity: 0,
                    time: this.switcher._getRandomTime(),
                    onComplete: () => {
                        if (this._icon !== null) {
                           this._icon.destroy();
                           this._icon = null;
                        }
                    },
                });
            }

            if (this.switcher._iconScaleUpDown) {
                if (this._icon !== null) {
                    let t = this._icon.get_transition('scale-x');
                        if (!t || t.get_interval().peek_final_value() !== 0) {
                        this.switcher._manager.platform.tween(this._icon, {
                            transition: 'easeInOutQuint',
                            scale_x: 0,
                            scale_y: 0,
                            time: this.switcher._getRandomTime(),
                            onComplete: () => {
                                if (this._icon !== null) {
                                    this._icon.destroy();
                                    this._icon = null;
                                }
                            },
                        });
                    }
                }
            }
        }
    }

    removeMouseOverIcon() {
        if (this._mouseOverIcon !== null && !this._mouseOverIcon.removing) {
            this._mouseOverIcon.removing = true;
            if (this.switcher._iconFadeInOut) {
                this.switcher._manager.platform.tween(this._mouseOverIconBox, {
                    transition: 'easeInOutQuint',
                    opacity: 0,
                    time: this.switcher._getRandomTime(),
                    onComplete: () => {
                        if (this._mouseOverIcon !== null) {
                           this._mouseOverIcon.destroy();
                           this._mouseOverIcon = null;
                        }
                    },
                });
            }

            if (this.switcher._iconScaleUpDown) {
                if (this._mouseOverIcon !== null) {
                    let t = this._mouseOverIcon.get_transition('scale-x');
                        if (!t || t.get_interval().peek_final_value() !== 0) {
                        this.switcher._manager.platform.tween(this._mouseOverIcon, {
                            transition: 'easeInOutQuint',
                            scale_x: 0,
                            scale_y: 0,
                            time: this.switcher._getRandomTime(),
                            onComplete: () => {
                                if (this._mouseOverIcon !== null) {
                                    this._mouseOverIcon.destroy();
                                    this._mouseOverIcon = null;
                                }
                            },
                        });
                    }
                }
            }
        }
    }

    startDestroying() {
        this._destroying = true;
        this.removeIcon();
        this.removeMouseOverIcon();
        this.removeHighlight();
    }

    vfunc_enter_event(_crossingEvent) {
        if (this._destroying || this.switcher._animatingClosed || this._entered === true) {
            return Clutter.EVENT_PROPAGATE;
        }
        this._entered = true;
        if (this.switcher._settings.raise_mouse_over) {
            this.makeTopLayer(this.switcher.previewActor);
        }
        if (this.switcher._settings.highlight_mouse_over) {
            this.addHighlight();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_leave_event(_crossingEvent) {
        if (this._destroying) return Clutter.EVENT_PROPAGATE;
        this.removeHighlight();
        this.removeMouseOverIcon();
        this._entered = false;
        if (this.switcher._settings.raise_mouse_over && !this.switcher._animatingClosed) {
            this.switcher._updatePreviews(true, 0);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * Gets the pivot point relative to the preview.
     *
     * @param {Placement} placement
     * @return {Graphene.Point}
     */
    get_pivot_point_placement(placement) {
        let xFraction;
        let yFraction;
        // Set xFraction
        switch (placement) {
            case Placement.TOP_LEFT:
            case Placement.LEFT:
            case Placement.BOTTOM_LEFT:
                xFraction = 0;
                break;

            case Placement.TOP:
            case Placement.CENTER:
            case Placement.BOTTOM:
                xFraction = 0.5;
                break;

            case Placement.TOP_RIGHT:
            case Placement.RIGHT:
            case Placement.BOTTOM_RIGHT:
                xFraction = 1;
                break;

            default:
                throw new Error("Unknown placement given");
        }

        // Set yFraction
        switch (placement) {
            case Placement.TOP_LEFT:
            case Placement.TOP:
            case Placement.TOP_RIGHT:
                yFraction = 0;
                break;

            case Placement.LEFT:
            case Placement.CENTER:
            case Placement.RIGHT:
                yFraction = 0.5;
                break;

            case Placement.BOTTOM_LEFT:
            case Placement.BOTTOM:
            case Placement.BOTTOM_RIGHT:
                yFraction = 1;
                break;

            default:
                throw new Error("Unknown placement given");
        }
        return new Graphene.Point({ x: xFraction, y: yFraction });
    }

   /**
     * Sets the pivot point placement, relative to the preview.
     *
     * @param {Placement} placement
     * @return {void}
     */
    set_pivot_point_placement(placement) {
        let point = this.get_pivot_point_placement(placement);
        this.set_pivot_point(point.x, point.y);
    }
});

export function findUpperLeftFromCenter(sideSize, position) {
    return position - sideSize / 2;
}
