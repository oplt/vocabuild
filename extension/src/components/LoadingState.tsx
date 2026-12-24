import { Box, Skeleton, Typography } from '@mui/material';

export function LoadingState({ word }: { word: string }) {
  return (
    <Box role="status" aria-live="polite" sx={{ display: 'grid', gap: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Finding the meaning of “{word}” and writing examples…
      </Typography>
      {[52, 64, 64].map((height, i) => (
        <Skeleton key={i} variant="rounded" animation="wave" height={height} />
      ))}
    </Box>
  );
}
