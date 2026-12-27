package cmd

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDevContainerPostCreate(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("DevContainer installer requires bash")
	}
	dir := t.TempDir()
	if err := runContainerize(dir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, ".devcontainer", "devcontainer.json"))
	if err != nil {
		t.Fatal(err)
	}
	var config devContainerConfig
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}

	// Emit a runnable fragment even on a truncated download.
	const stubs = `
curl() {
    echo "$*" >&2
    echo 'echo install; exit "$INSTALL_STATUS"'
    return "$CURL_STATUS"
}
autodev() { echo "autodev $*"; }
`
	const download = "-fsSL https://raw.githubusercontent.com/HEETMEHTA18/autodev/main/scripts/install.sh\n"
	for _, tc := range []struct {
		name, curlStatus, installStatus string
		wantExit                        int
		wantOutput                      string
	}{
		{"success", "0", "0", 0, download + "install\nautodev setup --yes\n"},
		{"download failure", "18", "0", 18, download},
		{"installer failure", "0", "1", 1, download + "install\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cmd := exec.Command("sh", "-c", stubs+config.PostCreateCmd)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "CURL_STATUS="+tc.curlStatus, "INSTALL_STATUS="+tc.installStatus)
			out, err := cmd.CombinedOutput()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.wantExit || string(out) != tc.wantOutput {
				t.Fatalf("got %v, %q; want exit %d, %q", err, out, tc.wantExit, tc.wantOutput)
			}
		})
	}
}
