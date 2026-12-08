#ifndef SPOTIRUST_DSP_H
#define SPOTIRUST_DSP_H

#include <stdint.h>

#define SR_MAX_BANDS 12

typedef struct SrDsp SrDsp;

typedef struct {
    float bass_db;
    float reverb;
    float reverb_size;
    float echo;
    float echo_time;
    float pan8d;
    float pan8d_period;
    float lowpass;
    float punch;
    float karaoke;
    float lofi;
    float width;
    float vinyl;
    float vinyl_speed;
    float normalize;
    float mono;
    float balance;
    uint32_t band_count;
    float band_frequency[SR_MAX_BANDS];
    float band_gain_db[SR_MAX_BANDS];
} SrParams;

SrDsp *sr_dsp_new(float sample_rate);
void sr_dsp_free(SrDsp *dsp);
void sr_dsp_set(SrDsp *dsp, const SrParams *params);
void sr_dsp_process(SrDsp *dsp, float *left, float *right, uint32_t frames);

#endif
