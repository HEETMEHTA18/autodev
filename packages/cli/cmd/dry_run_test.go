package cmd

import (
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDryRunLeavesTreeUnchanged(t *testing.T) {
	if i := slices.Index(os.Args, "--"); i >= 0 {
		// Use a fresh test process for each CLI invocation: Cobra and Viper retain state.
		rootCmd.SetArgs(os.Args[i+1:])
		if err := rootCmd.Execute(); err != nil {
			t.Fatal(err)
		}
		return
	}

	testBinary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		command string
		outputs []string
	}{
		{"ci", []string{".github/workflows/ci.yml"}},
		{"containerize", []string{".devcontainer/Dockerfile", ".devcontainer/devcontainer.json", ".vscode/extensions.json"}},
		{"migrate", []string{".autodev.yaml", ".autodev.json.bak"}},
	}

	for _, tt := range tests {
		t.Run(tt.command, func(t *testing.T) {
			for _, fixture := range []string{"empty", "populated"} {
				t.Run(fixture, func(t *testing.T) {
					dir := t.TempDir()
					work, home := filepath.Join(dir, "work"), filepath.Join(dir, "home")
					for _, path := range []string{work, home} {
						if err := os.Mkdir(path, 0755); err != nil {
							t.Fatal(err)
						}
					}

					var wantPaths []string
					if fixture == "populated" {
						writeDryRunFixture(t, work, "package.json", `{"name":"test"}`)
						writeDryRunFixture(t, work, ".cursorrules", "custom rule")
						for _, path := range tt.outputs {
							writeDryRunFixture(t, work, path, "# keep existing output\n")
						}
						wantPaths = append(wantPaths, tt.outputs...)
						if tt.command == "migrate" {
							writeDryRunFixture(t, work, ".autodev.json", `{"legacy":true}`)
							for _, name := range []string{".autodev", "config"} {
								base := ".config/autodev/" + name
								writeDryRunFixture(t, home, base+".json", `{"legacy":true}`)
								for _, suffix := range []string{".yaml", ".json.bak"} {
									writeDryRunFixture(t, home, base+suffix, "# keep existing output\n")
									wantPaths = append(wantPaths, filepath.Join(home, filepath.FromSlash(base+suffix)))
								}
							}
						}
					} else if tt.command != "migrate" {
						wantPaths = tt.outputs
					}

					before := snapshotDryRunTree(t, dir)
					cmd := exec.Command(testBinary, "-test.run=^TestDryRunLeavesTreeUnchanged$", "--", tt.command, "--dry-run")
					cmd.Dir = work
					cmd.Env = append(cmd.Environ(), "HOME="+home, "USERPROFILE="+home)
					output, err := cmd.CombinedOutput()
					if err != nil {
						t.Fatalf("command failed: %v\n%s", err, output)
					}

					after := snapshotDryRunTree(t, dir)
					for path, entry := range before {
						if got, ok := after[path]; !ok {
							t.Errorf("dry run removed %s", path)
						} else if got != entry {
							t.Errorf("dry run changed %s", path)
						}
					}
					for path := range after {
						if _, ok := before[path]; !ok {
							t.Errorf("dry run created %s", path)
						}
					}
					for _, path := range wantPaths {
						if !strings.Contains(string(output), filepath.FromSlash(path)) {
							t.Errorf("dry-run output missing %q:\n%s", path, output)
						}
					}
					t.Logf("workspace and home: %d entries before, %d after", len(before), len(after))
				})
			}
		})
	}
}

func writeDryRunFixture(t *testing.T, root, path, contents string) {
	t.Helper()
	file := filepath.Join(root, filepath.FromSlash(path))
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(contents), 0644); err != nil {
		t.Fatal(err)
	}
}

type dryRunTreeEntry struct {
	mode     fs.FileMode
	contents string
}

func snapshotDryRunTree(t *testing.T, root string) map[string]dryRunTreeEntry {
	t.Helper()
	tree := make(map[string]dryRunTreeEntry)
	err := fs.WalkDir(os.DirFS(root), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		snapshot := dryRunTreeEntry{mode: info.Mode()}
		if !entry.IsDir() {
			data, err := fs.ReadFile(os.DirFS(root), path)
			if err != nil {
				return err
			}
			snapshot.contents = string(data)
		}
		tree[path] = snapshot
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return tree
}
