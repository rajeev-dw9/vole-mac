package main

import (
	"errors"
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/net"
)

func clockAt(t time.Time) func() time.Time { return func() time.Time { return t } }

func TestNetworkRatesAcrossLongWatchIntervals(t *testing.T) {
	const mib = 1 << 20
	base := time.Now()
	c := Collector{cachedNetIPs: map[string]string{}}
	stats := []net.IOCountersStat{{Name: "en0"}, {Name: "en1"}}
	old := ioCountersFunc
	t.Cleanup(func() { ioCountersFunc = old })
	ioCountersFunc = func(bool) ([]net.IOCountersStat, error) { return stats, nil }

	c.lastNetIPAt = base
	c.collectNetwork(clockAt(base))
	for tick := 1; tick <= 2; tick++ {
		now := base.Add(time.Duration(tick) * 90 * time.Second)
		c.lastNetIPAt = now
		stats[0].BytesRecv += 90 * mib
		stats[0].BytesSent += 180 * mib
		if tick == 1 {
			stats = stats[:1]
		} else {
			stats = append(stats, net.IOCountersStat{Name: "en1", BytesRecv: 900 * mib})
		}
		got := c.collectNetwork(clockAt(now))
		if len(got) != 1 || got[0].Name != "en0" || got[0].RxRateMBs != 1 || got[0].TxRateMBs != 2 {
			t.Errorf("tick %d: want only en0 at 1 MiB/s down and 2 MiB/s up, got %+v", tick, got)
		}
	}
}

func TestNetworkRatesUseEachInterfacesLastSample(t *testing.T) {
	const mib = 1 << 20
	interfaceStats := func(name string, rx, tx uint64) net.IOCountersStat {
		return net.IOCountersStat{Name: name, BytesRecv: rx * mib, BytesSent: tx * mib}
	}
	primary := "en0"
	peer := "en1"
	for _, tc := range []struct {
		name  string
		omit  bool
		fail  bool
		reset bool
	}{
		{name: "present throughout"},
		{name: "missing from a successful sample", omit: true},
		{name: "failed collection", fail: true},
		{name: "reset while missing", omit: true, reset: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := time.Now()
			c := Collector{cachedNetIPs: map[string]string{}, lastNetIPAt: base}
			old := ioCountersFunc
			t.Cleanup(func() { ioCountersFunc = old })
			var stats []net.IOCountersStat
			var err error
			ioCountersFunc = func(bool) ([]net.IOCountersStat, error) { return stats, err }
			stats = []net.IOCountersStat{interfaceStats(primary, 10, 20), interfaceStats(peer, 100, 100)}
			initial := c.collectNetwork(clockAt(base))
			if len(initial) != 2 || initial[0].RxRateMBs != 0 || initial[1].RxRateMBs != 0 {
				t.Fatalf("initial sample should establish a baseline: %+v", initial)
			}
			stats = []net.IOCountersStat{interfaceStats(peer, 102, 103)}
			if !tc.omit {
				stats = append(stats, interfaceStats(primary, 11, 24))
			}
			if tc.fail {
				err = errors.New("synthetic collection error")
			}
			middle := c.collectNetwork(clockAt(base.Add(time.Second)))
			if tc.fail && len(middle) != 0 {
				t.Fatalf("failed collection should have no rows: %+v", middle)
			}
			err = nil
			rx, tx := uint64(12), uint64(28)
			wantRx, wantTx := 1.0, 4.0
			if tc.reset {
				rx, tx, wantRx, wantTx = 0, 0, 0, 0
			}
			stats = []net.IOCountersStat{interfaceStats(primary, rx, tx), interfaceStats(peer, 104, 106)}
			stats = append(stats, interfaceStats("en2", 8192, 4096))
			rates := make(map[string]NetworkStatus)
			for _, row := range c.collectNetwork(clockAt(base.Add(2 * time.Second))) {
				rates[row.Name] = row
			}
			if len(rates) != 2 {
				t.Fatalf("new interface should establish a baseline without publishing cumulative counters: %+v", rates)
			}
			if got := rates[peer]; got.RxRateMBs != 2 || got.TxRateMBs != 3 {
				t.Errorf("peer rates = (%g, %g), want (2, 3)", got.RxRateMBs, got.TxRateMBs)
			}
			if got := rates[primary]; got.RxRateMBs != wantRx || got.TxRateMBs != wantTx {
				t.Errorf("returning interface rates = (%g, %g), want (%g, %g)", got.RxRateMBs, got.TxRateMBs, wantRx, wantTx)
			}
			stats = []net.IOCountersStat{interfaceStats("en2", 8193, 4098)}
			next := c.collectNetwork(clockAt(base.Add(3 * time.Second)))
			if len(next) != 1 || next[0].Name != "en2" || next[0].RxRateMBs != 1 || next[0].TxRateMBs != 2 {
				t.Fatalf("new interface's second sample = %+v", next)
			}
		})
	}
}

// The clock must be read after the counters: bytes that arrived while the
// collection was busy with other work belong to a longer interval.
func TestRatesUseTheTimeOfTheCounterRead(t *testing.T) {
	const mib = 1 << 20
	now := time.Now()
	clock := func() time.Time { return now }
	oldNet, oldDisk := ioCountersFunc, diskIOCountersFunc
	t.Cleanup(func() { ioCountersFunc, diskIOCountersFunc = oldNet, oldDisk })
	var bytes uint64
	ioCountersFunc = func(bool) ([]net.IOCountersStat, error) {
		now, bytes = now.Add(time.Second), bytes+10*mib
		return []net.IOCountersStat{{Name: "en0", BytesRecv: bytes}}, nil
	}
	diskIOCountersFunc = func() (map[string]disk.IOCountersStat, error) {
		now, bytes = now.Add(time.Second), bytes+10*mib
		return map[string]disk.IOCountersStat{"disk0": {WriteBytes: bytes}}, nil
	}

	c := Collector{cachedNetIPs: map[string]string{}, lastNetIPAt: now}
	c.collectNetwork(clock)
	if got := c.collectNetwork(clock); len(got) != 1 || got[0].RxRateMBs != 10 {
		t.Errorf("network rate = %+v, want 10 MiB/s", got)
	}
	c.collectDiskIO(clock)
	if got := c.collectDiskIO(clock); got.WriteRate != 10 {
		t.Errorf("disk rate = %+v, want 10 MiB/s", got)
	}
}
