package config_test

import (
	"testing"

	"video-canvas/internal/config"
)

func TestScultaEnvironment(t *testing.T) {
	for _, value := range []string{"off", "/usr/local/bin/sculta", ""} {
		t.Setenv("APP_SCULTA_BIN", value)
		cfg, err := config.Load("../../../configs/config.yaml")
		if err != nil || cfg.Sculta.Bin != value {
			t.Fatalf("Sculta 路径未读取 %q %v", value, err)
		}
	}
}
