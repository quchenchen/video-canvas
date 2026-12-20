package canvasgraph

import "encoding/json"

func (e *directorEditor) applyAddActor(op *directorActorOp) error {
	actors := stageList(e.state, "actors")
	if len(actors) >= DirectorMaxActors {
		return directorInvalid("人物最多 %d 个，当前已满", DirectorMaxActors)
	}
	id, err := e.newObjectID(op.ID, actors, "a_")
	if err != nil {
		return err
	}
	model, err := directorModelValue(op.FigureModel)
	if err != nil {
		return err
	}
	pose, err := directorPoseValue(op.PosePreset)
	if err != nil {
		return err
	}
	label := "角色"
	if text, set, err := directorOptionalStringPtr(op.Label, 128, "label"); err != nil {
		return err
	} else if set {
		label = text
	}
	color := directorActorColor
	if text, set, err := directorOptionalStringPtr(op.Color, 64, "color"); err != nil {
		return err
	} else if set {
		color = text
	}
	position := []any{0.0, 0.0, 0.0}
	if len(op.Position) > 0 {
		if position, err = directorVec3Raw(op.Position, false, "position"); err != nil {
			return err
		}
	}
	rotationY, _, err := directorBoundedNumber(op.RotationY, "rotationY")
	if err != nil {
		return err
	}
	height := directorFigureHeight(model)
	if value, set, err := directorPositiveNumber(op.Height, "height"); err != nil {
		return err
	} else if set {
		height = value
	}
	actor := map[string]any{
		"id": id, "label": label, "color": color, "position": position,
		"rotationY": rotationY, "height": height, "posePreset": pose, "figureModel": model,
	}
	if joints, clearField, err := parseDirectorPoseJoints(op.PoseJoints); err != nil {
		return err
	} else if !clearField && joints != nil {
		actor["poseJoints"] = joints
	}
	if keys, err := parseDirectorKeys(op.Keys, false, "keys"); err != nil {
		return err
	} else if len(keys) > 0 {
		actor["keys"] = keys
	}
	applyDirectorFlags(actor, op.Visible, op.Locked)
	e.state["actors"] = append(actors, actor)
	return nil
}

func applyDirectorFlags(target map[string]any, visible, locked *bool) {
	if visible != nil {
		if *visible {
			delete(target, "visible")
		} else {
			target["visible"] = false
		}
	}
	if locked != nil {
		if *locked {
			target["locked"] = true
		} else {
			delete(target, "locked")
		}
	}
}

func applyOptionalStringField(target map[string]any, key string, value *string, limit int) error {
	text, set, err := directorOptionalStringPtr(value, limit, key)
	if err != nil {
		return err
	}
	if set {
		target[key] = text
	}
	return nil
}

func applyOptionalVec3Field(target map[string]any, key string, raw json.RawMessage, positive bool) error {
	if len(raw) == 0 {
		return nil
	}
	vec, err := directorVec3Raw(raw, positive, key)
	if err != nil {
		return err
	}
	target[key] = vec
	return nil
}

func applyOptionalBoundedNumberField(target map[string]any, key string, value *float64) error {
	number, set, err := directorBoundedNumber(value, key)
	if err != nil {
		return err
	}
	if set {
		target[key] = number
	}
	return nil
}

func applyOptionalPositiveNumberField(target map[string]any, key string, value *float64) error {
	number, set, err := directorPositiveNumber(value, key)
	if err != nil {
		return err
	}
	if set {
		target[key] = number
	}
	return nil
}

func applyActorModel(actor map[string]any, op *directorActorOp) error {
	if op.FigureModel == nil {
		return nil
	}
	model, err := directorModelValue(op.FigureModel)
	if err != nil {
		return err
	}
	previous := directorString(actor["figureModel"])
	actor["figureModel"] = model
	if op.Height == nil && model != previous {
		scale, _ := directorNumberIn(actor["uniformScale"], 0.8, 1.2)
		if scale == 0 {
			scale = 1
		}
		actor["height"] = directorFigureHeight(model) * scale
	}
	return nil
}

func applyActorPosePreset(actor map[string]any, posePreset *string) error {
	if posePreset == nil {
		return nil
	}
	pose, err := directorPoseValue(posePreset)
	if err != nil {
		return err
	}
	actor["posePreset"] = pose
	return nil
}

func applyActorPoseJoints(actor map[string]any, raw json.RawMessage) error {
	if len(raw) == 0 {
		return nil
	}
	joints, clearField, err := parseDirectorPoseJoints(raw)
	if err != nil {
		return err
	}
	if clearField {
		delete(actor, "poseJoints")
	} else {
		actor["poseJoints"] = joints
	}
	return nil
}

func applyActorKeys(actor map[string]any, raw json.RawMessage) error {
	if len(raw) == 0 {
		return nil
	}
	keys, err := parseDirectorKeys(raw, false, "keys")
	if err != nil {
		return err
	}
	if len(keys) == 0 {
		delete(actor, "keys")
	} else {
		actor["keys"] = keys
	}
	return nil
}

func (e *directorEditor) applyUpdateActor(op *directorActorOp) error {
	actors := stageList(e.state, "actors")
	_, actor, err := e.requireItem(actors, op.ID, "人物")
	if err != nil {
		return err
	}
	if err := applyOptionalStringField(actor, "label", op.Label, 128); err != nil {
		return err
	}
	if err := applyOptionalStringField(actor, "color", op.Color, 64); err != nil {
		return err
	}
	if err := applyActorModel(actor, op); err != nil {
		return err
	}
	if err := applyActorPosePreset(actor, op.PosePreset); err != nil {
		return err
	}
	if err := applyOptionalVec3Field(actor, "position", op.Position, false); err != nil {
		return err
	}
	if err := applyOptionalBoundedNumberField(actor, "rotationY", op.RotationY); err != nil {
		return err
	}
	if err := applyOptionalPositiveNumberField(actor, "height", op.Height); err != nil {
		return err
	}
	if err := applyActorPoseJoints(actor, op.PoseJoints); err != nil {
		return err
	}
	if err := applyActorKeys(actor, op.Keys); err != nil {
		return err
	}
	applyDirectorFlags(actor, op.Visible, op.Locked)
	return nil
}
