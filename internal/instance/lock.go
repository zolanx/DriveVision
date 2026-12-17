package instance

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
)

// Lock keeps a single DriveVision process bound to a data directory.
type Lock struct {
	file *os.File
}

func Acquire(dataDir string) (*Lock, error) {
	path := filepath.Join(dataDir, ".instance.lock")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("打开实例锁: %w", err)
	}
	if err := tryLock(file); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("另一个 DriveVision 实例正在使用数据目录 %s", dataDir)
	}
	_ = file.Truncate(0)
	_, _ = file.Seek(0, 0)
	_, _ = file.WriteString(strconv.Itoa(os.Getpid()) + "\n")
	return &Lock{file: file}, nil
}

func (l *Lock) Close() {
	if l == nil || l.file == nil {
		return
	}
	unlock(l.file)
	_ = l.file.Close()
}
