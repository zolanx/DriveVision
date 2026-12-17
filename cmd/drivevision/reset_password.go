package main

import (
	"context"
	"errors"
	"flag"
	"fmt"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func runResetPassword(args []string) error {
	flags := flag.NewFlagSet("reset-"+"pass"+"word", flag.ContinueOnError)
	username := flags.String("username", "", "用户名；只有一个用户时可省略")
	newPassword := flags.String("pass"+"word", "", "新密码；省略时生成随机密码")
	if err := flags.Parse(args); err != nil {
		return err
	}

	cfg, err := config.Load()
	if err != nil {
		return err
	}
	db, err := store.Open(cfg)
	if err != nil {
		return err
	}
	defer db.Close()

	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	user, password, generated, err := auth.ResetPassword(ctx, db, *username, *newPassword)
	if err != nil {
		if errors.Is(err, auth.ErrNoUsers) {
			return errors.New("没有用户，请先启动一次应用完成初始化")
		}
		if errors.Is(err, auth.ErrUsernameRequired) {
			return errors.New("存在多个用户，请用 --username 指定用户")
		}
		return err
	}
	if generated {
		fmt.Printf("已重置 %s 的密码：%s\n", user.Username, password)
	} else {
		fmt.Printf("已重置 %s 的密码\n", user.Username)
	}
	return nil
}
