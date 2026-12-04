package initialize

import "context"

func (a *App) startFiling() func() {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		if a.virtualHumans != nil {
			a.virtualHumans.RunFiling(ctx)
		}
	}()
	return func() {
		cancel()
		<-done
	}
}
